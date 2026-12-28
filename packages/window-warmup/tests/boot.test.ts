// 带路页 boot.js 的失败测试（抄 fingerprint tests/boot.test.ts 的做法）：
// 在新上下文里执行脚本，断言跳转目标；并确保脚本没有任何联网调用
// （magpie 页面 CSP connect-src 'none'，只能整页跳转）。
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../page/boot.js", import.meta.url), "utf8");

test("脚本中不出现 fetch / XMLHttpRequest / WebSocket", () => {
  expect(source).not.toMatch(/fetch|XMLHttpRequest|WebSocket/);
});

interface BootResult {
  destination?: URL;
  said: { texts: string[] };
  /** 每次 location.replace 的地址 */
  replaced: string[];
  /** 还没到点的定时器；run() 让最早的那个到点 */
  timers: { ms: number; fn: () => void }[];
  run: () => number;
  /** 「重试」按钮的点击 */
  clicks: (() => void)[];
}

async function boot(opts: {
  dark?: boolean;
  tokens?: Record<string, string>;
  service?: string;
  port?: number;
  remote?: boolean;
} = {}): Promise<BootResult> {
  const said = { texts: [] as string[] };
  const clicks: (() => void)[] = [];
  const el = () => {
    const kids: { textContent: string; style: Record<string, string>; appendChild: (x: unknown) => void }[] = [];
    return {
      textContent: "",
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      addEventListener: (t: string, fn: () => void) => {
        if (t === "click") clicks.push(fn);
      },
      appendChild(child: { textContent?: string }) {
        kids.push(child as never);
        said.texts.push(String(child?.textContent ?? ""));
      },
    };
  };
  const saidEl = el();
  const timers: { ms: number; fn: () => void }[] = [];
  const run = () => {
    const t = timers.shift();
    t?.fn();
    return t?.ms ?? -1;
  };
  const replaced: string[] = [];
  let destination: URL | undefined;
  const document = {
    getElementById: (_id: string) => saidEl,
    createElement: (_tag: string) => el(),
  };
  await runInNewContext(source, {
    URL,
    URLSearchParams,
    btoa,
    atob,
    document,
    // 跳转在这里不会真的离开这一页：正好是 WebKit 跳到没人听的地址时的样子
    setTimeout: (fn: () => void, ms: number) => {
      timers.push({ ms, fn });
      return timers.length;
    },
    window: {
      magpie: {
        ready: Promise.resolve({ dark: opts.dark ?? true, tokens: opts.tokens }),
        service: opts.service ?? "",
        options: { get: async () => ({ port: opts.port }) },
      },
    },
    location: {
      hostname: opts.remote ? "magpie.example" : "127.0.0.1",
      href: opts.remote ? "http://magpie.example/boot/index.html" : "http://127.0.0.1/boot/index.html",
      replace: (url: string) => {
        replaced.push(url);
        destination = new URL(url);
      },
    },
  });
  // 带路页内部有多个 await（ready、options.get），等一个宏任务让它们全部走完
  await new Promise((r) => setTimeout(r, 0));
  return { destination, said, replaced, timers, run, clicks };
}

test("有 magpie.service → 跳 service，并带上主题与令牌", async () => {
  const r = await boot({
    service: "http://magpie.example:8080/plugins/scheduled-messages/",
    tokens: { "--magpie-bg": "#101217" },
  });
  expect(r.destination?.origin).toBe("http://magpie.example:8080");
  expect(r.destination?.pathname).toBe("/plugins/scheduled-messages/");
  expect(r.destination?.searchParams.get("theme")).toBe("dark");
  const tokens = r.destination?.searchParams.get("tokens") ?? "";
  const decoded = JSON.parse(
    new TextDecoder().decode(Uint8Array.from(atob(tokens), (c) => c.charCodeAt(0))),
  ) as Record<string, string>;
  expect(decoded["--magpie-bg"]).toBe("#101217");
});

test("无 service → 跳 127.0.0.1 的插件端口", async () => {
  const r = await boot();
  expect(r.destination?.hostname).toBe("127.0.0.1");
  expect(r.destination?.port).toBe("3492"); // 默认端口与 package.json 的 magpie.options 一致
  expect(r.destination?.searchParams.get("theme")).toBe("dark");
});

test("插件选项 port 覆盖默认端口", async () => {
  const r = await boot({ port: 4567 });
  expect(r.destination?.port).toBe("4567");
});

test("无效端口退回默认 3492", async () => {
  const r = await boot({ port: -1 });
  expect(r.destination?.port).toBe("3492");
});

test("浅色主题跟随宿主", async () => {
  const r = await boot({ dark: false });
  expect(r.destination?.searchParams.get("theme")).toBe("light");
});

test("远程打开且无 service → 原地不动，给出 SSH 端口转发提示", async () => {
  const r = await boot({ remote: true, port: 3492 });
  expect(r.destination).toBeUndefined();
  expect(r.said.texts.join("\n")).toContain("SSH");
  expect(r.said.texts.join("\n")).toContain("3492");
});

test("跳不过去（服务在换宿主的空档里不在）→ 不一直停在「正在连接」：说出来、给重试、自己再跳（#2127）", async () => {
  const r = await boot({ port: 4567 });
  expect(r.replaced).toHaveLength(1);
  // 跳成了这一页就没了，定时器也不会走；还在，就是没跳成
  expect(r.run()).toBe(3000);
  expect(r.said.texts.join("\n")).toContain("127.0.0.1:4567");
  expect(r.said.texts.join("\n")).toContain("重试");
  expect(r.replaced).toHaveLength(2);
  expect(new URL(r.replaced[1]!).port).toBe("4567");
  // 越隔越久地再跳，最长 15 秒一次，不放弃
  expect(r.run()).toBe(6000);
  expect(r.run()).toBe(12000);
  expect(r.run()).toBe(15000);
  expect(r.run()).toBe(15000);
  expect(r.replaced).toHaveLength(6);
  // 「重试」立刻再跳一次，地址不变
  expect(r.clicks).toHaveLength(1);
  r.clicks[0]!();
  expect(r.replaced).toHaveLength(7);
  expect(r.replaced[6]).toBe(r.replaced[0]);
});

test("magpie web 的转发地址跳不过去也一样重试，提示里不写 127.0.0.1", async () => {
  const r = await boot({ service: "http://magpie.example:8080/_magpie/service/x/" });
  r.run();
  expect(r.replaced).toHaveLength(2);
  expect(new URL(r.replaced[1]!).origin).toBe("http://magpie.example:8080");
  expect(r.said.texts.join("\n")).not.toContain("127.0.0.1");
});

test("页面资源与 API 全走相对路径：任意服务前缀下都落回转发内，本地直达不受影响", async () => {
  // magpie web 把服务转发在自己的前缀路径下，根绝对引用会解析到宿主根而 404
  const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
  expect(html).not.toContain('href="/');
  expect(html).not.toContain('src="/');
  const app = await readFile(new URL("../web/app.ts", import.meta.url), "utf8");
  expect(app).not.toMatch(/["'`]\/api\//);
  expect(app).not.toContain('src="/');
  // 相对引用的解析语义：转发前缀下落回前缀内，本地根路径下等价于根绝对
  const base = "http://magpie.example:8080/plugins/scheduled-messages/";
  expect(new URL("app.js", base).pathname).toBe("/plugins/scheduled-messages/app.js");
  expect(new URL("style.css", base).pathname).toBe("/plugins/scheduled-messages/style.css");
  expect(new URL("api/state", base).pathname).toBe("/plugins/scheduled-messages/api/state");
  expect(new URL("api/state", "http://127.0.0.1:3492/").pathname).toBe("/api/state");
});

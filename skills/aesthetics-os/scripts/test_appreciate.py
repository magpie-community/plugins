#!/usr/bin/env python3
"""appreciate.py 回归：审美解读（说出「为什么好」）。

与 test_aos.py 同一写法：每条 ✅/⛔ 一行，末尾「断言 N/N 通过」，失败非零退出。
重点测两件事：解读能不能登记，以及**编造能不能被拒**（这是这个功能的立身之本）。

用法：python scripts/test_appreciate.py [仓库根目录]
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8")
        except Exception:
            pass

SCRIPTS = Path(__file__).resolve().parent
PASSED = 0
FAILED = 0


def check(ok: bool, label: str) -> None:
    global PASSED, FAILED
    if ok:
        PASSED += 1
        print(f"✅ {label}")
    else:
        FAILED += 1
        print(f"⛔ {label}")


def run(project: Path, *argv: str) -> tuple[int, str]:
    env = dict(**__import__("os").environ)
    env["PYTHONIOENCODING"] = "utf-8"
    env["TMP"] = env["TEMP"] = str(Path(tempfile.gettempdir()))
    p = subprocess.run([sys.executable, str(SCRIPTS / "appreciate.py"), "--root", str(project)]
                       + [str(a) for a in argv],
                       text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                       encoding="utf-8", errors="replace", env=env)
    return p.returncode, p.stdout


def make_image(path: Path) -> None:
    from PIL import Image, ImageDraw
    img = Image.new("RGB", (900, 675), "#f8f8f5")
    d = ImageDraw.Draw(img)
    d.ellipse((560, 330, 680, 410), fill="#1c1b1a")
    d.line((0, 560, 900, 600), fill="#9a958c", width=2)
    img.save(path)


def prepare(project: Path, image: Path) -> tuple[str | None, dict]:
    _, out = run(project, "prepare", image)
    m = re.search(r"([0-9a-f]{32})", out)
    jm = re.search(r'\{\s*\n\s*"flat_area".*?\n\}', out, re.S)
    return (m.group(1) if m else None), (json.loads(jm.group(0)) if jm else {})


def base_points(metrics: dict, fabricated_ref: str | None = None,
                fabricated_value: float | None = None) -> list[dict]:
    fa = metrics.get("flat_area", 0.9)
    cx = metrics.get("centroid_x", 0.5)
    p1 = {
        "location": "画面右下三分之一处", "type": "weight",
        "evidence_basis": "measured", "metric_ref": "flat_area", "metric_value": fa,
        "observed": "一枚深色圆点落在偏心位置，四周是几乎等值的浅色底",
        "mechanism": f"留白占比 {fa:.2f}，重量被推到边缘，中心空出来",
        "effect": "视线先落在空处，再被那一点墨色拽过去",
    }
    p2 = {
        "location": "画面底部偏下", "type": "restraint",
        "evidence_basis": "measured", "metric_ref": "centroid_x", "metric_value": cx,
        "observed": "一条极淡的横线托住下缘，重心横向偏右",
        "mechanism": f"重心 x 坐标 {cx:.2f}，横向重量集中，纵向靠细线稳住",
        "effect": "画面不飘也不僵，像被一只手轻轻按住",
    }
    if fabricated_ref is not None:
        p1["metric_ref"] = fabricated_ref
    if fabricated_value is not None:
        p1["metric_value"] = fabricated_value
    return [p1, p2]


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="aos-appr-test-"))
    try:
        project = tmp / "proj"
        image = tmp / "work.png"
        make_image(image)

        # ── prepare ──────────────────────────────────────────────
        code, out = run(project, "prepare", image)
        check(code == 0, "prepare 成功执行")
        check("审美解读" in out or "鉴赏家" in out, "prepare 输出解读任务说明")
        check("不查 6 红线" in out or "不是 critique" in out, "prepare 明确与 critique 划清界限")
        challenge, metrics = prepare(project, image)
        check(challenge is not None, "prepare 签发挑战令牌")
        check(len(metrics) >= 20, f"prepare 内嵌真实形式指纹（{len(metrics)} 项）")
        check("flat_area" in metrics and "centroid_x" in metrics, "指纹含 flat_area 与 centroid_x")

        # ── 编造必须被拒（本功能立身之本）────────────────────────
        fabricated = [
            ("编造不存在的字段名", base_points(metrics, fabricated_ref="nonexistent_metric_xyz")),
            ("编造离谱数值", base_points(metrics, fabricated_value=999.0)),
        ]
        for label, pts in fabricated:
            payload = {"challenge": challenge, "judge": "test-fixture",
                       "conclusion": "好", "points": pts}
            f = tmp / f"{label}.json"
            f.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            c, o = run(project, "register", image, "--file", f)
            check(c != 0, f"{label} → 拒绝登记")
            check("编造" in o, f"{label} → 拒绝理由点明编造")

        # 空话形容词
        vague = {"challenge": challenge, "judge": "test-fixture", "conclusion": "好",
                 "points": [
                     {"location": "整体画面", "type": "purpose", "evidence_basis": "visual",
                      "metric_ref": None, "metric_value": None,
                      "observed": "整体很有高级感，配色和谐，留白得当",
                      "mechanism": "高级", "effect": "让人看着很舒服"},
                     {"location": "画面中央", "type": "system", "evidence_basis": "visual",
                      "metric_ref": None, "metric_value": None,
                      "observed": "几个元素之间的关系处理得比较克制统一",
                      "mechanism": "统一", "effect": "整体感强"},
                 ]}
        f = tmp / "vague.json"
        f.write_text(json.dumps(vague, ensure_ascii=False), encoding="utf-8")
        c, o = run(project, "register", image, "--file", f)
        check(c != 0, "空话形容词 → 拒绝登记")
        check("宽泛词" in o, "空话 → 拒绝理由点明宽泛词")

        # 缺 judge
        anon = {"challenge": challenge, "conclusion": "好", "points": base_points(metrics)}
        f = tmp / "anon.json"
        f.write_text(json.dumps(anon, ensure_ascii=False), encoding="utf-8")
        c, o = run(project, "register", image, "--file", f)
        check(c != 0, "匿名解读 → 拒绝登记")

        # 点太少
        few = {"challenge": challenge, "judge": "test-fixture", "conclusion": "好",
               "points": base_points(metrics)[:1]}
        f = tmp / "few.json"
        f.write_text(json.dumps(few, ensure_ascii=False), encoding="utf-8")
        c, o = run(project, "register", image, "--file", f)
        check(c != 0, "只有 1 个点 → 拒绝登记")

        # ── 合法解读必须通过 ────────────────────────────────────
        legit = {"challenge": challenge, "judge": "test-fixture", "conclusion": "这处克制成立",
                 "points": base_points(metrics)}
        f = tmp / "legit.json"
        f.write_text(json.dumps(legit, ensure_ascii=False), encoding="utf-8")
        c, o = run(project, "register", image, "--file", f)
        check(c == 0, "合法解读 → 登记成功")
        check("已登记解读" in o, "登记后给出确认")
        check("数值实测" in o, "讲稿为每个实测点标注了实测依据")
        check("不是我瞎说" not in o,
              "讲稿不出现「不是我瞎说」——数字对不等于推理对，这种措辞会制造虚假可信度")
        check("不保证「为什么」" in o or "不保证" in o, "讲稿声明数值只保证是什么、不保证为什么")
        check("讲稿" in o, "输出可读给人听的讲稿")

        # ── 画外归因必须被拒（数字全对、因果说反）──────────────────────
        # 实测证实过：dark_share=0.6361 是真值，配上「画家用最便宜的颜料」
        # 这种荒谬因果仍能通过校验。数字防得住瞎编，防不住胡说。
        offcanvas = {"challenge": challenge, "judge": "test-fixture", "conclusion": "好",
                     "points": [
                         {"location": "画面左侧大面积深褐色背景区域", "type": "restraint",
                          "evidence_basis": "measured", "metric_ref": "dark_share",
                          "metric_value": metrics["dark_share"],
                          "observed": "背景是大面积深褐色，没有任何细节",
                          "mechanism": "因为暗部占比高，所以画家用的是最便宜的颜料，舍不得用亮色",
                          "effect": "整幅画显得很省钱"},
                         {"location": "少女左耳垂的珍珠位置", "type": "purpose",
                          "evidence_basis": "measured", "metric_ref": "centroid_x",
                          "metric_value": metrics["centroid_x"],
                          "observed": "珍珠在画面偏右的位置",
                          "mechanism": "重心偏右说明画家把画挂歪了，观众看到的是倾斜的画",
                          "effect": "让人产生不平衡感"},
                     ]}
        f = tmp / "offcanvas.json"
        f.write_text(json.dumps(offcanvas, ensure_ascii=False), encoding="utf-8")
        c, o = run(project, "register", image, "--file", f)
        check(c != 0, "画外归因（数字对、因果错）→ 拒绝登记")
        check("归因到" in o, "画外归因 → 拒绝理由点明归因类型")
        check("dark_share" in o or "数值" not in o,
              "拒绝理由不是数值问题（数值本身是对的）")

        # 画内机制不受影响。注意：令牌在成功登记后即被消费，
        # 所以这条必须重新 prepare 取新令牌，否则会因「未先 prepare」被拒——那是测试写错，不是误伤。
        ch_on, _ = prepare(project, image)
        onboard = {"challenge": ch_on, "judge": "test-fixture", "conclusion": "好",
                   "points": [
                       {"location": "画面左侧大面积深褐背景，少女左肩外侧到画布边缘",
                        "type": "restraint", "evidence_basis": "measured",
                        "metric_ref": "dark_share", "metric_value": metrics["dark_share"],
                        "observed": "近三分之二画面是近乎无细节的深褐色",
                        "mechanism": "暗部占比高，把可读的细节从背景里撤掉，背景只提供深度",
                        "effect": "人物像从黑暗里浮出来，注意力只能落在脸上"},
                       {"location": "少女右眼下方与鼻梁左侧的脸颊高光区",
                        "type": "material", "evidence_basis": "visual",
                        "metric_ref": None, "metric_value": None,
                        "observed": "额头到脸颊有一片连续的亮面，边缘逐渐化进暗部",
                        "mechanism": "单一光源从左上方打下，亮部到暗部之间留了过渡带",
                        "effect": "皮肤有了厚度，不是平涂也不是磨皮塑料感"},
                   ]}
        f = tmp / "onboard.json"
        f.write_text(json.dumps(onboard, ensure_ascii=False), encoding="utf-8")
        c, o = run(project, "register", image, "--file", f)
        check(c == 0, "画内机制（同样引 dark_share/centroid）→ 正常登记，不被误伤")

        # ── 观察与机制自相矛盾必须被拒 ─────────────────────────────
        # 实测证实过：范宽《溪山行旅图》edge_density=0.0047（维米尔 0.048，差 10 倍），
        # 但 edge_mean 只差 1.2 倍——皴法笔触细密却低对比，不计入「强边缘」。
        # 「山体布满细密皴擦」+「几乎没有笔触」→「山体平滑空洞」三个字段各自合法、
        # 互相矛盾，数值校验查不出来。曲解比编造更隐蔽。
        ch2, _ = prepare(project, image)
        contradict = {"challenge": ch2, "judge": "test-fixture", "conclusion": "好",
                      "points": [
                          {"location": "画面上半部主峰的山体表面，从峰顶到山腰的整片区域",
                           "type": "material", "evidence_basis": "measured",
                           "metric_ref": "edge_density", "metric_value": metrics["edge_density"],
                           "observed": "山体表面布满细密的纵向皴擦笔触，纹理极其繁密",
                           "mechanism": "边缘密度极低，说明画面几乎没有笔触，没有细节",
                           "effect": "山体显得平滑空洞，像一块没有细节的色块"},
                          {"location": "画面底部右下角，驮队所在的山道与溪流之间",
                           "type": "purpose", "evidence_basis": "measured",
                           "metric_ref": "centroid_y", "metric_value": metrics["centroid_y"],
                           "observed": "一队驮驴和行人沿山道行走，人物极小",
                           "mechanism": "重心纵向落在中线偏下，把巨峰和行旅压在同一条视觉线上",
                           "effect": "行人越小越显出山有多重"},
                      ]}
        f = tmp / "contradict.json"
        f.write_text(json.dumps(contradict, ensure_ascii=False), encoding="utf-8")
        c, o = run(project, "register", image, "--file", f)
        check(c != 0, "观察与机制自相矛盾（说繁密却推论几乎没有）→ 拒绝登记")
        check("自相矛盾" in o, "自相矛盾 → 拒绝理由点明矛盾")
        check("edge_mean" in o, "拒绝理由指出该用 edge_mean 而非 edge_density")

        # prepare 提示里必须带指标语义警示，否则解读者无从知道 edge_density 的真实含义
        _, prep_out = run(project, "prepare", image)
        check("语义警示" in prep_out, "prepare 提示含指标语义警示")
        check("edge_mean" in prep_out and "强边缘" in prep_out,
              "语义警示说明 edge_density 只统计强边缘、细节密度看 edge_mean")
        check("自检" in prep_out, "prepare 提示含写完自检三问")

        # ── 挑战令牌绑定像素 ────────────────────────────────────
        other = tmp / "other.png"
        from PIL import Image
        Image.new("RGB", (300, 200), "#000000").save(other)
        c, o = run(project, "register", other, "--file", f)
        check(c != 0, "换一张图用旧解读登记 → 拒绝（令牌与像素绑定）")

        print()
        print("─" * 52)
        print(f"断言 {PASSED}/{PASSED + FAILED} 通过")
        if FAILED:
            print(f"未通过 {FAILED} 条")
        return 0 if FAILED == 0 else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""审美解读：说出「为什么好」。

与 critique.py 的分工（必须分清，否则误用，详见 references/appreciate-protocol.md）：

    critique     判「够不够格交付」—— 自己的成品，交付前，查 6 红线，结论 pass/revise/reject
    appreciate   解读「为什么好」—— 任何作品（含他人作品），不查红线，输出可读给人听的解释

复用三轴（X理法↔天机 / Y饱满↔空灵 / Z刚↔柔）与五反射（目的信号/系统一致/材质真实/
具体性/克制）的语言——这套词表本身就是「好在哪」的描述框架，只是从「判定通过与否」
改造成「解读好在哪一类」。6 红线是查缺陷的，解读用不上，不混进来。

本脚本不“看”图，也绝不伪造解读。它只做两件事：
    prepare    先用 measure.py（可用时再加 euler_lens.py）实测这张图的真实形式指纹，
               把指纹写进提示里交给真实视觉执行，并签发挑战令牌（绑定像素哈希）。
    register   校验一份视觉返回的解读结果并登记。防瞎说的核心不是查红线，是数值核验：
               任何声称 evidence_basis=measured 的点，其 metric_ref/metric_value 必须
               命中、且在容差内等于这张图刚刚实测出的真实指纹——编一个不存在的字段
               或编一个假数值，直接拒绝登记。文字可以编，实测数字编不过。

用法：
    python appreciate.py prepare 作品.png [--taste 锚点.json]
    python appreciate.py register 作品.png --file 解读.json [--taste 锚点.json]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import secrets
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

# GBK 等遗留控制台无法编码 ✅/⛔：强制 UTF-8 输出（与 dsh_bridge.py 同一防护）
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8")
        except Exception:
            pass

sys.path.insert(0, str(Path(__file__).resolve().parent))
import measure as vmeasure  # noqa: E402  （同目录模块：真实形式指纹）
import critique as vcritique  # noqa: E402  （复用 load_taste，不重复实现）

CST = timezone(timedelta(hours=8))

# 宽泛形容词：与 aos.py 的 VAGUE_WORDS 同一清单——解读里出现即必须映射到具体机制
VAGUE_WORDS = (
    "高级感", "高级", "现代", "大气", "干净", "简约", "极简", "科技感",
    "人工智能感", "未来感", "氛围感", "国际范", "有质感", "精致",
)

# 画外归因（off-canvas attribution）：把画面特征归因于创作过程、作者意图或物理展示，
# 而不是画面本身的形式机制。数字可以全对，因果却完全说错——实测证实过：
#   dark_share=0.6361（真值）→「画家用最便宜的颜料」（荒谬）仍能通过校验，
#   而讲稿会标「不是我瞎说」，让这份胡说比没有数字的更可信。
# 这类说法的语言特征稳定：主语落在画外（画家/作者/颜料/成本/装裱/挂/价签）。
# 只拦「归因」，不拦对画面本身的描述——「笔触/光/构图/留白」这些是画内机制。
OFFCANVAS_PATTERNS = (
    (r"画家|作者|艺术家|创作者|大师", "归因到作者"),
    (r"颜料|油彩|画布|画框|装裱|裱", "归因到材料来源"),
    (r"省钱|便宜|成本|廉价|昂贵|预算", "归因到成本"),
    (r"挂歪|挂错|没挂正|摆放|悬挂|倾斜的画", "归因到物理展示"),
    (r"画展|展厅|博物馆|收藏|拍卖|赝品", "归因到流转语境"),
    (r"想表达|作者想|刻意想|故意要", "归因到作者意图"),
)

# 指标语义警示（metric semantic caveats）。
# 实测证实过：范宽《溪山行旅图》edge_density=0.0047（维米尔 0.048，差 10 倍），
# 但 edge_mean 0.0182 vs 0.0217 只差 1.2 倍——皴法笔触细密却低对比，
# 单像素梯度不到 EDGE_TOL=0.08，不计入「强边缘」。
# 一份解读写「山体布满细密皴擦」却推论「边缘密度低 = 几乎没有笔触 → 山体平滑空洞」
# 三个字段各自合法、互相矛盾，校验查不出来。数值防得住编造，防不住曲解。
METRIC_CAVEATS = (
    "  edge_density   只统计梯度 > 0.08 的「强边缘」像素占比。**低不等于没有笔触**——",
    "                 细密低对比的纹理（水墨皴擦、细排线）单像素梯度不到阈值，",
    "                 会被算成「无边缘」。判断「细节多不多」请看 edge_mean。",
    "  edge_mean      全体像素平均梯度，才是「细节密度」。",
    "  flat_area      平坦像素占比。高不等于「留白」：一张空洞米色图和精妙极简构图",
    "                 flat_area 都≈0.99（critique 协议里就记着这个混淆）。",
    "                 「留白」是你看见的构图事实，不是这个数字。",
    "  dark_share     暗部占比。暗部多不等于「压抑」；暗部可以是背景被撤空。",
    "  hue_families   色相族数。少不等于「单调」：单色水墨的层次在明度不在色相。",
    "  centroid_*     重心坐标，重心落在哪不等于「主体在哪」——",
    "                 重心是大面积深色块的加权位置，可能与主体位置无关。",
    "  euler_orient_entropy  方向熵。低=方向集中（塑料渐变），高=方向多样（自然笔意）；",
    "                 但纯噪声方向熵也高，须与 anisotropy 合看。",
)

# 「好的类型」词表：复用五反射 + 三轴的两个极性（饱满↔空灵、刚↔柔），
# 对应用户要的「克制/呼吸/重量/具体巧思」这类描述，而不是自由形容词。
TYPES = ("purpose", "system", "material", "specificity", "restraint", "breath", "weight")
TYPE_LABELS = {
    "purpose": "目的信号", "system": "系统一致", "material": "材质真实",
    "specificity": "具体性", "restraint": "克制", "breath": "呼吸（饱满↔空灵）",
    "weight": "重量（刚↔柔）",
}

MIN_TEXT_CHARS = 6
MIN_POINTS = 2
MIN_TYPES = 2

POINT_EXAMPLE = {
    "location": "画面右下角，孤舟与雾交界处",
    "type": "restraint",
    "evidence_basis": "measured",
    "metric_ref": "flat_area", "metric_value": 0.89,
    "observed": "留白占比89%，船体缩成雾中一点墨色",
    "mechanism": "边缘密度仅1%、无锐边、饱和度低",
    "effect": "视线先落在大片留白的呼吸感上，孤舟像被天地推远而非近景道具",
}
SCHEMA_EXAMPLE = {
    "points": [POINT_EXAMPLE, {**POINT_EXAMPLE, "type": "breath", "evidence_basis": "visual",
                               "metric_ref": None, "metric_value": None}],
    "judge": "vision_analyze / agnes-2.5-flash / human",
    "challenge": "<prepare 输出的品味挑战>",
}


def now() -> str:
    return datetime.now(CST).isoformat(timespec="microseconds")


def die(message: str) -> None:
    print(f"⛔ {message}", file=sys.stderr)
    raise SystemExit(1)


def image_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def euler_metrics_safe(path: Path) -> dict:
    """惰性、尽力而为地补充欧拉透镜的少量标量信号；缺 numpy/Pillow 时静默返回空字典。

    这不是降级错误——appreciate 的核心指纹只依赖 measure.py。缺了这些键，
    任何引用它们的 metric_ref 在校验时会因为「不在真实指纹里」被拒绝，
    解读者会被自然地逼回 evidence_basis=visual，不需要专门报错。
    """
    try:
        import euler_lens as el
    except ImportError:
        return {}
    out: dict = {}
    try:
        hue = el.hue_phases(path)
        if hue.get("R") is not None:
            out["euler_hue_R"] = hue["R"]
        if hue.get("chroma_frac") is not None:
            out["euler_chroma_frac"] = hue["chroma_frac"]
    except Exception:
        pass
    try:
        gb = el.gabor_orientation(path)
        out["euler_orient_entropy"] = gb["orient_entropy"]
        out["euler_anisotropy"] = gb["anisotropy"]
    except Exception:
        pass
    try:
        pc = el.phase_congruency(path)
        out["euler_pc_kurtosis"] = pc["kurtosis"]
    except Exception:
        pass
    try:
        sp = el.spiral_analysis(path)
        out["euler_phi_dist"] = sp["nearest_phi_dist"]
    except Exception:
        pass
    return out


def issue_challenge(root: Path, image_path: Path) -> str:
    """签发挑战令牌并落到 .aos/appreciate-pending/<成品sha>.json，register 时校验后消费。

    与 critique.py 同一防伪模式，但用独立子目录：两套挑战互不干扰，
    一张图可以既被 critique 又被 appreciate 处理，各自的令牌分开记。
    """
    nonce = secrets.token_hex(16)
    pending_dir = root / ".aos" / "appreciate-pending"
    pending_dir.mkdir(parents=True, exist_ok=True)
    pending = pending_dir / f"{image_sha256(image_path)}.json"
    pending.write_text(json.dumps({"nonce": nonce, "at": now()}, ensure_ascii=False), encoding="utf-8")
    return nonce


def build_prompt(image_path: Path, metrics: dict, taste: dict | None = None,
                  challenge: str | None = None) -> str:
    lines = [
        "你是鉴赏家，任务是向完全不懂设计的人解读这张作品「好在哪」——不是打分，不是验收。",
        "只说真实看见的，不堆形容词；每个点要对应到画面具体位置和一个形式机制，",
        "不接受「高级」「有质感」「精致」这类空话。这不是 critique：不判 pass/fail，",
        "不查 6 红线，哪怕是别人的作品也可以解读。",
        f"解读对象：{image_path.name}",
        "",
        "【这张图的真实形式指纹（由 measure.py / euler_lens.py 实测，不是你估的）】",
        json.dumps(metrics, ensure_ascii=False, indent=2),
        "",
        "【指标语义警示——用错含义比用错数值更危险，读完再引】",
        *METRIC_CAVEATS,
        "",
        "【任务】给出至少 2 个「好在哪」的点，覆盖至少 2 种类型，每点须包含：",
        "  location        画面具体位置",
        "  type            purpose(目的信号) / system(系统一致) / material(材质真实) /",
        "                  specificity(具体性) / restraint(克制) / breath(呼吸：饱满↔空灵) /",
        "                  weight(重量：刚↔柔)",
        "  evidence_basis  measured（引用上面真实指纹的某个字段）或 visual（指纹测不到，",
        "                  但你真看见了，例如构图叙事、符号含义）",
        "  metric_ref / metric_value  仅 measured 时必填；字段名与数值必须与上面真实指纹",
        "                  一致（容差：绝对 0.03 或相对 8%，编数字会被拒绝登记）",
        "  observed        看见的事实",
        "  mechanism       形式机制（不是形容词）",
        "  effect          对观众的感知效果",
        "必须声明 judge（谁/什么视觉做的解读）——不接受匿名解读。",
        "",
        "【自检：写完每个点，回头核对三件事】",
        "  1. observed 与 mechanism 说的是同一件事吗？（眼睛说「笔触繁密」，",
        "     机制却说「几乎没有笔触」——这种自相矛盾必须改掉）",
        "  2. mechanism 引用的指标，其语义和你的结论对得上吗？（见上面的语义警示）",
        "  3. effect 是从 mechanism 推出来的吗？还是只是又一句好话？",
    ]
    coords = (taste or {}).get("user_taste_coordinates") if taste else None
    if coords:
        lines.append(
            f"（参考品味锚点 X{coords.get('x', 0):+d} Y{coords.get('y', 0):+d} "
            f"Z{coords.get('z', 0):+d}，仅供参考，不是评分标准）"
        )
    if challenge:
        lines.append(f"【挑战令牌】输出 JSON 必须包含 challenge 字段，值为：{challenge}（register 校验，防编造解读）")
    lines += [
        "",
        "只输出一个 JSON 对象，不要 markdown 围栏、不要解释。结构：",
        json.dumps(SCHEMA_EXAMPLE, ensure_ascii=False, indent=2),
    ]
    return "\n".join(lines)


def _within_tolerance(claimed: float, actual: float) -> bool:
    return abs(claimed - actual) <= max(0.03, 0.08 * abs(actual))


def validate_interpretation(result: dict, metrics: dict) -> list[str]:
    problems: list[str] = []
    if not isinstance(result, dict):
        return ["解读结果必须是 JSON 对象"]

    points = result.get("points")
    if not isinstance(points, list):
        points = []
    if len(points) < MIN_POINTS:
        problems.append(f"至少需要 {MIN_POINTS} 个「好在哪」的点（points 数组）")

    seen_types: set[str] = set()
    for i, point in enumerate(points, 1):
        if not isinstance(point, dict):
            problems.append(f"第 {i} 点不是对象")
            continue
        ptype = point.get("type")
        if ptype not in TYPES:
            problems.append(f"第 {i} 点 type 非法（需 {'/'.join(TYPES)} 之一）")
        else:
            seen_types.add(ptype)
        for field in ("location", "observed", "mechanism", "effect"):
            if len(str(point.get(field, "")).strip()) < MIN_TEXT_CHARS:
                problems.append(f"第 {i} 点缺「{field}」的具体描述（≥{MIN_TEXT_CHARS} 字）")

        basis = point.get("evidence_basis")
        if basis not in ("measured", "visual"):
            problems.append(f"第 {i} 点 evidence_basis 必须是 measured/visual")
        elif basis == "measured":
            ref = point.get("metric_ref")
            if ref not in metrics:
                problems.append(f"第 {i} 点声称 measured 但 metric_ref「{ref}」不在真实指纹里（疑似编造）")
            else:
                try:
                    claimed = float(point.get("metric_value"))
                except (TypeError, ValueError):
                    problems.append(f"第 {i} 点 metric_value 不是数字")
                else:
                    actual = float(metrics[ref])
                    if not _within_tolerance(claimed, actual):
                        problems.append(
                            f"第 {i} 点声称 {ref}={claimed}，但实测 {ref}={actual}，超出容差（疑似编造数值）"
                        )

        for field in ("mechanism", "effect"):
            text = str(point.get(field, ""))
            for word in VAGUE_WORDS:
                for match in re.finditer(re.escape(word), text):
                    tail = text[match.end():match.end() + 40]
                    if not re.match(r"\s*[=：]", tail):
                        problems.append(f"第 {i} 点「{field}」用了宽泛词「{word}」未映射到具体机制")
                        break

        # 画外归因：数字对但因果说反，是本功能最危险的失效模式——
        # 讲稿会标「不是我瞎说」，让读者把实测数字的信任错给整段推理。
        for field in ("mechanism", "effect"):
            text = str(point.get(field, ""))
            for pattern, label in OFFCANVAS_PATTERNS:
                if re.search(pattern, text):
                    problems.append(
                        f"第 {i} 点「{field}」{label}——解读须说明画面内的形式机制，"
                        f"而不是猜测画面之外的创作过程或展示条件"
                    )
                    break

        # 观察与机制自相矛盾：眼睛说「笔触繁密」，机制却说「几乎没有笔触」。
        # 三个字段各自合法、互相打架，校验必须显式查。
        # 判据：observed 里出现「密/繁/细腻/层层/布满」这类「多」的词，
        # 而 mechanism 断言「几乎没有/没有/极少/无」——方向相反。
        observed_text = str(point.get("observed", ""))
        mechanism_text = str(point.get("mechanism", ""))
        dense_words = ("繁密", "细密", "密集", "布满", "层层", "细腻", "繁琐", "大量")
        absent_words = ("几乎没有", "没有笔触", "没有纹理", "没有细节", "极少", "毫无")
        if any(w in observed_text for w in dense_words) and any(w in mechanism_text for w in absent_words):
            problems.append(
                f"第 {i} 点 observed 说画面「{next(w for w in dense_words if w in observed_text)}」，"
                f"mechanism 却断言「几乎没有」——观察与机制自相矛盾。"
                f"注意 edge_density 只统计强边缘（梯度>0.08），"
                f"细密低对比的纹理会被算成无边缘，判断细节请用 edge_mean"
            )

    if len(seen_types) < MIN_TYPES:
        problems.append(f"{len(points)} 个点只覆盖 {len(seen_types)} 种类型，至少要 {MIN_TYPES} 种不同类型的好")

    if not str(result.get("judge", "")).strip():
        problems.append("必须声明 judge（谁/什么视觉做的解读）：不接受匿名解读")

    return problems


def bind_interpretation(state: dict, image_path: Path, result: dict, metrics: dict,
                         root: Path | None = None) -> dict:
    problems = validate_interpretation(result, metrics)
    if problems:
        raise ValueError("；".join(problems))
    path = Path(image_path).expanduser().resolve()
    if not path.is_file():
        raise ValueError(f"作品不存在：{image_path}")
    if root is not None:
        pending = root / ".aos" / "appreciate-pending" / f"{image_sha256(path)}.json"
        if not pending.is_file():
            raise ValueError("未先 appreciate prepare 签发挑战令牌（防编造解读）：先对同一作品跑 prepare 再 register")
        expected = json.loads(pending.read_text(encoding="utf-8"))["nonce"]
        if str(result.get("challenge", "")).strip() != expected:
            raise ValueError("challenge 与 prepare 挑战令牌不符：这份解读不是对当前作品的")
        pending.unlink()
    record = {
        "path": str(path), "sha256": image_sha256(path),
        "judge": result.get("judge"),
        "types": sorted({p.get("type") for p in result.get("points", []) if isinstance(p, dict)}),
        "n_points": len(result.get("points", [])),
        "result": result, "metrics": metrics, "at": now(),
    }
    state.setdefault("appreciations", []).append(record)
    return record


def render_narrative(result: dict) -> str:
    lines = ["讲稿（可读给人听）：", ""]
    for i, p in enumerate(result.get("points", []), 1):
        if p.get("evidence_basis") == "measured":
            # 措辞刻意只承诺「数值是真的」，不承诺「推理是对的」——
            # 实测证实过数字全对而因果说反的情况，所以不能写「不是我瞎说」这类
            # 会被读者误读成「整段可信」的标注。
            basis = f"（数值实测：{p.get('metric_ref')}={p.get('metric_value')}）"
        else:
            basis = "（指纹测不到，此点凭视觉判断）"
        lines.append(
            f"{i}. 好在{p.get('location', '（未定位）')}：{p.get('observed', '')}。"
            f"机制是{p.get('mechanism', '')}{basis}，"
            f"给人的感觉是{p.get('effect', '')}。"
            f"——这是「{TYPE_LABELS.get(p.get('type'), p.get('type'))}」类型的好。"
        )
    lines.append("")
    lines.append("说明：实测数值保证「是什么」，不保证「为什么」。因果推理仍可能出错，请自行判断。")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="appreciate.py", description="审美解读：说出「为什么好」（真实视觉执行）")
    parser.add_argument("--root", default=".", help="项目目录")
    sub = parser.add_subparsers(dest="command", required=True)

    prepare = sub.add_parser("prepare", help="实测真实指纹并生成解读提示（交给视觉模型）")
    prepare.add_argument("image")
    prepare.add_argument("--taste", help="品味锚点 JSON 路径")

    register = sub.add_parser("register", help="校验并登记一份视觉解读结果")
    register.add_argument("image")
    register.add_argument("--file", required=True, help="解读结果 JSON 文件")
    register.add_argument("--taste")

    args = parser.parse_args(argv)
    root = Path(args.root).expanduser().resolve()
    image = Path(args.image).expanduser()
    if not image.is_file():
        die(f"作品不存在：{args.image}")

    try:
        metrics = dict(vmeasure.fingerprint(image))
    except Exception as error:  # noqa: BLE001
        die(f"无法测量真实指纹，拒绝解读（没测过等于没看过）：{error}")
    metrics.pop("pixels", None)
    metrics.update(euler_metrics_safe(image))

    taste = vcritique.load_taste(root, getattr(args, "taste", None))
    state_path = root / ".aos" / "state.json"
    state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.is_file() else {}

    if args.command == "prepare":
        nonce = issue_challenge(root, image)
        print(build_prompt(image, metrics, taste, challenge=nonce))
        print(f"\n# 成品哈希：{image_sha256(image)}")
        print(f"# 品味挑战：{nonce}")
        return 0

    result = json.loads(Path(args.file).expanduser().read_text(encoding="utf-8"))
    try:
        record = bind_interpretation(state, image, result, metrics, root=root)
    except ValueError as error:
        die(f"解读不合格，拒绝登记：{error}")

    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")

    print(
        f"✅ 已登记解读：{image.name}（{record['n_points']} 点，"
        f"{len(record['types'])} 种类型，judge: {record['judge']}）"
    )
    print()
    print(render_narrative(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

# build_workflow.py - generates workflow.drawio + workflow.svg (same geometry).
# v4 design: the visual center is the REAL mechanism (one Task-tool subagent
# call); every other module keeps its important details. Real terminology only:
# Task tool / subagent / context window / prompt / SKILL.md / Read / Write.
# Re-run after edits:  python docs/diagrams/build_workflow.py
import xml.etree.ElementTree as ET
import os

OUT = os.path.dirname(os.path.abspath(__file__))

C_STROKE = "#5B7A99"; C_FILL = "#EEF3F8"; C_TEXT = "#1F3A57"
C_YOU_F = "#FBEAD3"; C_YOU_S = "#C9913B"; C_YOU_T = "#7A5414"
C_AG_F = "#E6F2E6"; C_AG_S = "#5F8F63"; C_AG_T = "#2C5430"
C_GREY = "#5E718A"; C_BAND_F = "#F5F7FA"; C_BAND_S = "#B8C5D3"

def xesc(s):
    return (s.replace("&", "&amp;").replace("<", "&lt;")
             .replace(">", "&gt;").replace('"', "&quot;"))

W_PAGE, H_PAGE = 1420, 700

# ---------------- content (single source for svg + drawio) ----------------
YOU_TITLE = "你（人）"
YOU_LINES = [
    "· 提需求（一句话或需求文档）",
    "· 审 IR / PilotPlan，选择 milestone 粒度",
    "· 硬规则或 QA 返工时拍板",
    "· 看 qa-report 和证据收货",
]
YOU_NOTE = "--auto 可跳过确认，决策留痕"
MAIN_TITLE = "Claude Code 主会话"
MAIN_SUB = "执行 /veripilot:ir /veripilot:dev /veripilot:pilot 命令模板"
MAIN_LINES = [
    "· 解析参数，建 workspace 档案",
    "· 维护 IR/PilotPlan/relations/pilot-state",
    "· 按阶段调用 Task 工具启动子代理",
    "· 跑 readiness/flow/scope/QA 门禁",
    "· 汇总外部 adapter 证据和报告",
]
MAIN_RED = "业务代码只在受控 build 阶段修改"
ANAT_TITLE = "核心机制：一次 Task 工具调用 = 一个一次性的子代理上下文窗口"
ANAT_IN_TITLE = "进（每次调用只带这三样）"
ANAT_IN = [
    ("① prompt：本次任务说明（干什么、相关", "文件路径、红线）——不携带聊天历史"),
    ("② 用 Skill 工具加载本阶段的", "SKILL.md（方法论文件）"),
    ("③ 用 Read 只读指定的那几篇 Kit 文档", "（不是 3600 篇全读）"),
]
ANAT_C = ["子代理", "harmony-app-builder", "（agents/ 下定义）", "全新上下文窗口", "干完这一件事即销毁"]
ANAT_OUT_TITLE = "出（只有两样离开）"
ANAT_OUT = ["④ 用 Write 把产物写成", "workspace/ 下的文件", "", "⑤ 返回消息（结果摘要）", "带回主会话"]
STATIONS = [
    ("0 整理 IR", ["SKILL: ir-generation", "领域基线补齐产品闭环", "IR.md + ir-state.json"]),
    ("1 拆 SR/定计划", ["SKILL: sr-decomposition", "选择 milestone 粒度", "PilotPlan + relations.json"]),
    ("2 选 Kit、查文档", ["SKILL: kit-selection", "逐 SR 跑 VeriKit 召回", "拿不准按五条规则问你"]),
    ("3 写开发文档", ["SKILL: prd-synthesis", "固化文件名/数据键/权限/验收", "contract-check 机械校验"]),
    ("4 按 milestone 写代码", ["flow/scope 放行", "只实现当前 contains SR", "Kit dispatch + Skill trace"]),
    ("5 QA/验收", ["static-gate + pilot-qa", "证据类别齐全才 accepted", "visual-deferral 不冒充 runtime"]),
]
WS_TITLE = "唯一记忆：workspace/<需求>/ —— ④ 子代理把产物写到这里，① 下一次调用从这里取材料；阶段之间不共享对话"
WS_LINE = ("IR.md/ir-state → SR.md → PilotPlan.md/relations.json/pilot-state.json → kit-map.md → PRD.md → prd-status.md/qa-report.md"
           " ｜ artifacts/（外部证据/截图/测试/skill-calls）｜ registry.json")
TOOLS_TITLE = "确定性工具层（核心脚本 + 外部工具探测，不是 AI——同样输入永远同样输出）"
TOOLS = [
    ("VeriKit CLI", ["外部安装或同级 ../VeriKit", "BM25 在 100 个 Kit 里", "初筛出 top-10 候选"]),
    ("VeriKit Kit 文档", ["VeriKit 插件/skills 提供", "参考文档按需读取", "VeriPilot 不生成/内置全集"]),
    ("lib/ 校验与状态脚本", ["contract/static/readiness/flow/scope", "state/lock/registry/relations", "evidence/qa/trace/metrics"]),
    ("外部 adapter", ["构建/签名/运行可选接入", "产物经 evidence 归档", "核心仓库不内置"]),
]
ENTRY_1 = "其他入口：/veripilot:ir 只整理意图；/veripilot:select 只跑到选型报告；/veripilot:dev 跑工作流管线；/veripilot:pilot 加协同 gate 与 milestone QA；/veripilot:veripilot-status 读 registry.json。"
ENTRY_2 = "中断续跑：重新进入时主会话用 lib/state.js 看 workspace 缺哪个文件，从那一步接着跑。"
LEGEND = "颜色：橙 = 需要你出现｜蓝 = 主会话（编排）｜绿 = 子代理上下文（一次性）｜灰 = 文件与脚本（确定性）"

# ---------------- geometry ----------------
Y_TOP = 26
Y_A = 56; H_BOX = 168
X_YOU, W_YOU = 24, 212
X_MAIN, W_MAIN = 262, 268
X_AN, W_AN = 604, 792; H_AN = 168
Y_ST, H_ST = 280, 96
Y_WS, H_WS = 414, 54
Y_TL, H_TL = 502, 92
Y_NOTE = 620
Y_LEG = 684
ST_X0, ST_W, ST_GAP = 24, 217, 13
TL_X0, TL_W, TL_GAP = 24, 335, 12

# ---------------- svg ----------------
S = []
S.append(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W_PAGE} {H_PAGE}" font-family="PingFang SC, Microsoft YaHei, sans-serif">')
S.append(f'<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="{C_STROKE}"/></marker>'
         f'<marker id="aro" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="{C_YOU_S}"/></marker>'
         f'<marker id="arg" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="{C_AG_S}"/></marker></defs>')
S.append(f'<rect width="{W_PAGE}" height="{H_PAGE}" fill="white"/>')

def rect(x, y, w, h, fill, stroke, dashed=False, sw=1.4, rx=8):
    dash = ' stroke-dasharray="6 4"' if dashed else ""
    S.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{dash}/>')

def txt(x, y, s, fs=12, fc=C_GREY, anchor="start", bold=False):
    b = ' font-weight="bold"' if bold else ""
    S.append(f'<text x="{x}" y="{y}" font-size="{fs}" fill="{fc}" text-anchor="{anchor}"{b}>{xesc(s)}</text>')

def line(x1, y1, x2, y2, color=C_STROKE, dashed=False, marker="ar", sw=1.6):
    dash = ' stroke-dasharray="5 4"' if dashed else ""
    S.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{sw}"{dash} marker-end="url(#{marker})"/>')

# top end-to-end strip
txt(24, Y_TOP, "端到端：你的一句话需求", 13, C_TEXT, bold=True)
line(230, Y_TOP - 4, W_PAGE - 200, Y_TOP - 4)
txt(W_PAGE - 24, Y_TOP, "PRD 合约 + 可追踪证据", 13, C_TEXT, anchor="end", bold=True)

# you box
rect(X_YOU, Y_A, W_YOU, H_BOX, C_YOU_F, C_YOU_S)
txt(X_YOU + W_YOU / 2, Y_A + 24, YOU_TITLE, 14, C_YOU_T, "middle", True)
for k, l in enumerate(YOU_LINES):
    txt(X_YOU + 12, Y_A + 50 + k * 24, l, 11.5, C_YOU_T)
txt(X_YOU + 12, Y_A + H_BOX - 14, YOU_NOTE, 10.5, C_YOU_S)

# main box
rect(X_MAIN, Y_A, W_MAIN, H_BOX, C_FILL, C_STROKE)
txt(X_MAIN + W_MAIN / 2, Y_A + 22, MAIN_TITLE, 14, C_TEXT, "middle", True)
txt(X_MAIN + W_MAIN / 2, Y_A + 40, MAIN_SUB, 10.5, C_GREY, "middle")
for k, l in enumerate(MAIN_LINES):
    txt(X_MAIN + 12, Y_A + 62 + k * 19, l, 11.5, C_TEXT)
txt(X_MAIN + W_MAIN / 2, Y_A + H_BOX - 12, MAIN_RED, 11.5, "#9A3B3B", "middle", True)

# you <-> main
line(X_YOU + W_YOU, Y_A + 50, X_MAIN - 3, Y_A + 50, C_YOU_S, marker="aro")
txt((X_YOU + W_YOU + X_MAIN) / 2, Y_A + 44, "提需求", 10.5, C_YOU_T, "middle")
line(X_MAIN, Y_A + 112, X_YOU + W_YOU + 3, Y_A + 112, C_YOU_S, dashed=True, marker="aro")
txt((X_YOU + W_YOU + X_MAIN) / 2, Y_A + 106, "确认/拍板/报告", 10.5, C_YOU_T, "middle")

# anatomy (double border)
rect(X_AN - 4, Y_A - 10, W_AN + 8, H_AN + 20, "white", C_AG_S, sw=2.2, rx=12)
rect(X_AN, Y_A, W_AN, H_AN, "#FBFDFB", C_AG_S, sw=1.0)
txt(X_AN + W_AN / 2, Y_A + 22, ANAT_TITLE, 14.5, C_AG_T, "middle", True)
IN_X = X_AN + 16
txt(IN_X, Y_A + 46, ANAT_IN_TITLE, 11.5, C_AG_T, bold=True)
for k, (l1, l2) in enumerate(ANAT_IN):
    txt(IN_X, Y_A + 66 + k * 34, l1, 11, C_TEXT)
    txt(IN_X + 14, Y_A + 80 + k * 34, l2, 11, C_TEXT)
SB_X, SB_W = X_AN + 398, 178
rect(SB_X, Y_A + 40, SB_W, H_AN - 52, C_AG_F, C_AG_S)
for k, l in enumerate(ANAT_C):
    txt(SB_X + SB_W / 2, Y_A + 62 + k * 20, l, 12 if k in (0, 3) else 10.5, C_AG_T, "middle", k in (0, 3))
OUT_X = X_AN + 592
txt(OUT_X, Y_A + 46, ANAT_OUT_TITLE, 11.5, C_AG_T, bold=True)
for k, l in enumerate(ANAT_OUT):
    if l:
        txt(OUT_X, Y_A + 66 + k * 18, l, 11, C_TEXT)
mid_y = Y_A + 40 + (H_AN - 52) / 2
line(SB_X - 10, mid_y, SB_X - 2, mid_y, C_AG_S, marker="arg")
line(SB_X + SB_W + 2, mid_y, SB_X + SB_W + 12, mid_y, C_AG_S, marker="arg")

# main -> anatomy + return
gap_cx = (X_MAIN + W_MAIN + X_AN - 8) / 2
line(X_MAIN + W_MAIN, Y_A + 86, X_AN - 11, Y_A + 86)
txt(gap_cx, Y_A + 62, "Task 调用", 11, C_TEXT, "middle", True)
txt(gap_cx, Y_A + 76, "×(6+N) 次", 11, C_TEXT, "middle", True)
line(X_AN - 8, Y_A + 122, X_MAIN + W_MAIN + 3, Y_A + 122, C_STROKE, dashed=True)
txt(gap_cx, Y_A + 142, "返回消息", 10.5, C_GREY, "middle")
txt(gap_cx, Y_A + 156, "（⑤）", 10.5, C_GREY, "middle")

# stage strip
txt(ST_X0, Y_ST - 8, "这套调用被用在六个阶段——机制相同，换的只是 SKILL.md 和带进去的材料：", 12.5, C_TEXT, bold=True)
for i, (t, lines) in enumerate(STATIONS):
    x = ST_X0 + i * (ST_W + ST_GAP)
    if i == 4:  # stacked shadow = repeated per milestone/SR slice
        rect(x + 6, Y_ST + 10, ST_W, H_ST, "#EDF3ED", C_AG_S, sw=1)
        rect(x + 3, Y_ST + 7, ST_W, H_ST, "#F2F7F2", C_AG_S, sw=1)
    rect(x, Y_ST + 4, ST_W, H_ST, C_AG_F if i == 4 else "#F2F8F2", C_AG_S)
    txt(x + ST_W / 2, Y_ST + 24, t, 12.5, C_AG_T, "middle", True)
    for k, l in enumerate(lines):
        txt(x + ST_W / 2, Y_ST + 42 + k * 15, l, 10.5, C_TEXT, "middle")
    if i < len(STATIONS) - 1:
        line(x + ST_W + 1, Y_ST + 4 + H_ST / 2, x + ST_W + ST_GAP - 3, Y_ST + 4 + H_ST / 2)

# workspace band + anatomy arrows
rect(24, Y_WS, W_PAGE - 48, H_WS, C_BAND_F, C_BAND_S, dashed=True)
txt(42, Y_WS + 22, WS_TITLE, 12, C_TEXT, bold=True)
txt(42, Y_WS + 41, WS_LINE, 10.5, C_GREY)

# tools band
txt(TL_X0, Y_TL - 8, TOOLS_TITLE, 12.5, C_TEXT, bold=True)
for i, (t, lines) in enumerate(TOOLS):
    x = TL_X0 + i * (TL_W + TL_GAP)
    rect(x, Y_TL + 4, TL_W, H_TL, C_BAND_F, C_BAND_S)
    txt(x + TL_W / 2, Y_TL + 24, t, 12, C_TEXT, "middle", True)
    for k, l in enumerate(lines):
        txt(x + TL_W / 2, Y_TL + 42 + k * 16, l, 10.5, C_GREY, "middle")

# entry note + legend
rect(24, Y_NOTE - 14, W_PAGE - 48, 44, "white", "#8AA1B8")
txt(42, Y_NOTE + 3, ENTRY_1, 11, C_GREY)
txt(42, Y_NOTE + 20, ENTRY_2, 11, C_GREY)
txt(24, Y_LEG, LEGEND, 11.5, C_GREY)
S.append("</svg>")
with open(os.path.join(OUT, "workflow.svg"), "w", encoding="utf-8", newline="\n") as f:
    f.write("\n".join(S))

# ---------------- drawio mirror ----------------
cells = []; _id = [1]
def nid():
    _id[0] += 1
    return f"n{_id[0]}"

def dbox(x, y, w, h, label, fill, stroke, fc, fs=11, bold=0, dashed=0, align="center"):
    i = nid()
    st = (f"rounded=1;whiteSpace=wrap;html=1;fillColor={fill};strokeColor={stroke};fontColor={fc};"
          f"fontSize={fs};fontStyle={1 if bold else 0};align={align};spacing=8;arcSize=8;"
          f"{'dashed=1;' if dashed else ''}")
    cells.append(f'<mxCell id="{i}" value="{xesc(label)}" style="{st}" vertex="1" parent="1">'
                 f'<mxGeometry x="{x}" y="{y}" width="{w}" height="{h}" as="geometry"/></mxCell>')
    return i

def dedge(s, t, color=C_STROKE, dashed=0, label=""):
    i = nid()
    st = (f"edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor={color};strokeWidth=1.6;"
          f"fontSize=10;fontColor={C_GREY};{'dashed=1;' if dashed else ''}")
    cells.append(f'<mxCell id="{i}" value="{xesc(label)}" style="{st}" edge="1" parent="1" '
                 f'source="{s}" target="{t}"><mxGeometry relative="1" as="geometry"/></mxCell>')

you = dbox(X_YOU, Y_A, W_YOU, H_BOX, YOU_TITLE + "\n" + "\n".join(YOU_LINES) + "\n" + YOU_NOTE,
           C_YOU_F, C_YOU_S, C_YOU_T, 11, 1, align="left")
mn = dbox(X_MAIN, Y_A, W_MAIN, H_BOX, MAIN_TITLE + "\n" + MAIN_SUB + "\n" + "\n".join(MAIN_LINES) + "\n" + MAIN_RED,
          C_FILL, C_STROKE, C_TEXT, 11, 1, align="left")
an_label = (ANAT_TITLE + "\n" + ANAT_IN_TITLE + "\n"
            + "\n".join(a + b for a, b in ANAT_IN) + "\n"
            + "→ " + " ".join(ANAT_C) + "\n"
            + ANAT_OUT_TITLE + " " + " ".join(l for l in ANAT_OUT if l))
an = dbox(X_AN, Y_A - 10, W_AN, H_AN + 20, an_label, "#FBFDFB", C_AG_S, C_AG_T, 10, 1, align="left")
dedge(you, mn, C_YOU_S, label="提需求")
dedge(mn, you, C_YOU_S, 1, "确认/拍板/报告")
dedge(mn, an, label="Task 调用 ×(6+N)")
dedge(an, mn, C_STROKE, 1, "返回消息")
prev = None
for i, (t, lines) in enumerate(STATIONS):
    x = ST_X0 + i * (ST_W + ST_GAP)
    b = dbox(x, Y_ST + 4, ST_W, H_ST, t + "\n" + "\n".join(lines),
             C_AG_F if i == 4 else "#F2F8F2", C_AG_S,
             C_AG_T, 10, 1)
    if prev:
        dedge(prev, b)
    prev = b
ws = dbox(24, Y_WS, W_PAGE - 48, H_WS, WS_TITLE + "\n" + WS_LINE, C_BAND_F, C_BAND_S, C_GREY, 10, 0, 1, align="left")
dedge(an, ws, C_AG_S, label="④ 写入 / ① 读出")
for i, (t, lines) in enumerate(TOOLS):
    dbox(TL_X0 + i * (TL_W + TL_GAP), Y_TL + 4, TL_W, H_TL, t + "\n" + "\n".join(lines),
         C_BAND_F, C_BAND_S, C_TEXT, 10, 1)
dbox(24, Y_NOTE - 14, W_PAGE - 48, 44, ENTRY_1 + "\n" + ENTRY_2, "white", "#8AA1B8", C_GREY, 10, 0, align="left")
dbox(24, Y_LEG - 14, W_PAGE - 48, 26, LEGEND, "none", "none", C_GREY, 10, 0, align="left")

drawio = ('<mxfile host="app.diagrams.net" type="device">\n'
          '  <diagram id="workflow" name="运行机制">\n'
          f'    <mxGraphModel dx="1100" dy="700" grid="0" page="1" pageScale="1" pageWidth="{W_PAGE}" pageHeight="{H_PAGE}" math="0" shadow="0">\n'
          '      <root><mxCell id="0"/><mxCell id="1" parent="0"/>\n'
          + "\n".join(cells) +
          '\n      </root>\n    </mxGraphModel>\n  </diagram>\n</mxfile>')
with open(os.path.join(OUT, "workflow.drawio"), "w", encoding="utf-8", newline="\n") as f:
    f.write(drawio)

for fn in ("workflow.drawio", "workflow.svg"):
    ET.parse(os.path.join(OUT, fn))
    print("OK", fn)

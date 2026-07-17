# 生活小物 3D 生成管线

这个仓库把“描述一个生活小物”串成一条可重复执行、可版本管理的生产链：Codex 编写参数化设计规格，Blender 在无界面模式下生成真正的网格与材质，管线导出并校验 GLB，Three.js 工作室再把交付模型加入可交互的三维场景。

仓库目前包含一套完整的温馨风格家庭资产库：10 个房间分类、每类 20 件，共 200 件常见生活小物；另保留 `pocket-lamp`（便携氛围灯）作为最小单模型示例。每件资产的设计规格、图纸、构建记录、验证报告和网站使用的 GLB 都可追溯；`work/` 只存放可重新生成的中间文件。

私有在线工作室：[Object Studio](https://object-studio-3d.vegabeyond.chatgpt.site)（使用当前 ChatGPT 工作区身份登录）。

## 架构与数据流

```text
自然语言需求
    │
    ▼
Codex ──► designs/<slug>/model_spec.json   参数化设计规格（单一事实来源）
    │
    ▼
scripts/generate-model.ps1                 统一编排入口
    ├──► designs/<slug>/blueprint.svg      可读设计图纸
    ├──► Blender + build_model.py           网格、材质与层级结构生成
    ├──► web/public/models/<slug>.glb       自包含 glTF 2.0 交付模型
    ├──► validate_glb.py                    结构与交付约束校验
    └──► web/public/models/                 清单、验证报告、图纸副本与目录
                                                    │
                                                    ▼
                                     Three.js 场景编辑与实时展示
```

这条链路把“设计意图”和“生成结果”分开：修改外形、尺寸或颜色时应先改 `model_spec.json`，不要手工修改导出的 GLB。重新运行同一命令即可刷新图纸、模型和构建记录。

## 目录

```text
.
├─ designs/
│  ├─ household-200/          # 200 件资产库存、规格、风格指南与全量审计
│  │  └─ specs/<slug>/        # 每件物品的 model_spec.json 与 blueprint.svg
│  └─ pocket-lamp/
│     ├─ model_spec.json       # Codex 生成/维护的设计规格
│     ├─ codex-design-prompt.md # 让 Codex 产出合规规格的提示模板
│     ├─ blueprint.svg         # 管线生成的三视图/尺寸图纸
│     └─ pocket-lamp.blend     # 仅在 -SaveBlend 时生成（可选）
├─ pipeline/blender/
│  ├─ model_spec.schema.json   # 设计规格的 JSON Schema 契约
│  ├─ blueprint.py             # 从同一规格绘制 SVG 技术图纸
│  ├─ build_model.py           # 在 Blender 中构造模型并导出 GLB
│  └─ validate_glb.py          # 校验 GLB 交付文件
├─ pipeline/collection/
│  ├─ compile_specs.py         # 将库存编译成 200 份参数化规格
│  └─ validate_collection.py   # 全量库存、规格、目录与交付资产审计
├─ scripts/
│  ├─ generate-model.ps1       # 从单份规格到交付资产的一键入口
│  └─ generate-collection.ps1  # Blender 5.2 批量生成入口
├─ web/
│  ├─ app/                     # React/Three.js 工作室界面
│  └─ public/models/           # GLB、清单、验证报告、图纸和 catalog.json
└─ work/                       # Blender 下载、隔离的用户资源、临时 .blend 等（不提交）
```

## 依赖

- Windows PowerShell。
- Blender 5.2 LTS 或更高版本；需要支持后台模式、Python API 和 glTF 2.0 导出器。示例交付已在 Blender 5.2.0 LTS 实跑验证。
- Node.js `>=22.13.0`。
- pnpm `11.9.0`（版本固定在 `web/package.json` 的 `packageManager` 字段）。

模型生成脚本由 Blender 自带的 Python 解释器执行，不需要为基础管线另建 Python 虚拟环境。

## 快速开始

### 1. 配置 Blender

显式参数 `-BlenderExecutable` 和环境变量 `BLENDER_EXECUTABLE` 是严格覆盖项：指定后，脚本会校验该文件存在且版本不低于 5.2.0。没有覆盖项时，脚本会探测 `PATH`、`work/blender/` 下的便携版以及 Windows `Program Files/Blender Foundation/` 中的安装，读取实际版本并自动选择满足要求的最高版本。因此旧的便携版不会再抢先于 Blender 5.2 被选中：

```powershell
$env:BLENDER_EXECUTABLE = "C:\Program Files\Blender Foundation\Blender 5.2\blender.exe"
```

该变量只对当前 PowerShell 会话生效。若希望持久保存，可以使用 Windows 用户环境变量；不要把本机绝对路径提交进规格文件。后台任务默认把 Blender 用户资源隔离到 `work/blender-user-resources/`，避免个人偏好、插件和扩展缓存影响可复现性。

### 2. 生成并校验示例模型

在仓库根目录运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File .\scripts\generate-model.ps1 `
  -Spec designs\pocket-lamp\model_spec.json
```

成功后应得到：

- `designs/pocket-lamp/blueprint.svg`
- `web/public/models/pocket-lamp.glb`
- `web/public/models/pocket-lamp.manifest.json`
- `web/public/models/pocket-lamp.validation.json`
- `web/public/models/pocket-lamp-blueprint.svg`
- `web/public/models/catalog.json`

需要同时保留可编辑的 Blender 工程时加 `-SaveBlend`；输出为规格旁边的 `designs/pocket-lamp/pocket-lamp.blend`，不会放进网站公共目录。`-SkipBlueprint` 可跳过图纸重建，`-OutputDirectory` 可改写交付目录，`-BlenderExecutable` 可只为本次调用指定 Blender。`-MinimumBlenderVersion` 默认是 `5.2.0`，`-BlenderUserResources` 默认是 `work/blender-user-resources`：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File .\scripts\generate-model.ps1 `
  -Spec designs\pocket-lamp\model_spec.json `
  -BlenderExecutable "C:\Program Files\Blender Foundation\Blender 5.2\blender.exe" `
  -SaveBlend
```

命令失败时会返回非零退出码；不要把未通过验证的 GLB 当作交付资产。上面的 `ExecutionPolicy Bypass` 只作用于这次子进程，不会修改系统策略。如果当前 PowerShell 已允许本地脚本，也可以使用短命令：

```powershell
.\scripts\generate-model.ps1 -Spec designs\pocket-lamp\model_spec.json
```

### 3. 生成并审计 200 件家庭资产

规格已经提交到仓库。需要从规格重新生成全部 GLB、manifest、验证报告和图纸时运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File .\scripts\generate-collection.ps1 `
  -BlenderExecutable "C:\Program Files\Blender Foundation\Blender 5.2\blender.exe" `
  -Parallelism 4 `
  -Resume
```

`-Resume` 会跳过已经完整交付的资产；也可用 `-Room kitchen` 或 `-Id mug` 只生成指定范围。全量一致性检查：

```powershell
python .\pipeline\collection\validate_collection.py --phase all
```

成功结果应为 200 份规格、200 个家庭 GLB、每个房间恰好 20 件，并在 `designs/household-200/audit-report.json` 中记录零错误、零警告。

### 4. 启动 Three.js 工作室

```powershell
cd web
pnpm install
pnpm dev
```

在浏览器打开终端打印的本地地址。生产构建和静态检查：

```powershell
pnpm build
pnpm lint
pnpm test
```

## 模型与交付契约

每个物件使用一个稳定、URL 安全的 `<slug>`。它同时用于设计目录、GLB 文件名和网站目录项，例如：

```text
designs/pocket-lamp/model_spec.json
web/public/models/pocket-lamp.glb
/models/pocket-lamp.glb
```

`model_spec.json` 是生成源，而 `blueprint.svg`、`.glb`、manifest、验证报告和网站 catalog 是可重复生成的结果。完整约束定义在 `pipeline/blender/model_spec.schema.json`；不要只以 README 中的摘要代替 schema 校验。

规格 v1 的关键字段如下：

- `schema_version` 固定为 `1`；`id` 必须是小写连字符 slug，并与物件目录及输出文件名保持一致。
- `units` 固定为 `meters`；规格坐标采用右手系、Z 轴向上；`origin` 为 `ground_center` 或 `center`；`dimensions` 用正数声明整体 `width`、`depth`、`height`。
- `metadata` 至少包含 `category`、唯一的 `tags` 和 `version`，还可记录 `designer`、`license`、`design_notes`。
- `materials` 至少有一个材质。每个材质包含线性空间的 `base_color`、`metallic`、`roughness`；发光材质可增加 `emission_color` 与 `emission_strength`。
- `parts` 至少有一个部件，名称限 ASCII 字母、数字、下划线或连字符，并引用一个已声明材质。支持 `box`、`cylinder`、`cone`、`sphere`、`ellipsoid`、`torus`；每种 primitive 只填写其需要的尺寸字段。
- 部件位置使用 `location: [x, y, z]`，可选 `rotation_deg`、细分数量、倒角和光滑着色。`validation` 可调整绝对包围盒容差 `bounds_tolerance_m` 与相对容差 `bounds_relative_tolerance`。

交付到网站的文件必须满足以下约束：

- 为二进制 glTF 2.0（`.glb`），网格、材质和缓冲数据包含在单个文件内，不依赖本机绝对路径。
- 使用米制尺度；物件原点和落地面可预测，加入场景时不会漂浮或埋入地面。
- 节点和材质名称稳定、可读，便于调试和后续交互。
- 可被 Blender 重新导入及 Three.js `GLTFLoader` 直接载入。`validate_glb.py` 会检查 GLB 2.0 容器头、JSON chunk、场景/网格存在性、有限顶点、材质和包围盒/落地容差。
- 交付 GLB 放在 `web/public/models/` 并提交；Blender 备份、自动保存和 `work/` 中间文件不提交。

## 使用 Codex 新增一个生活小物

1. 给物件选择小写连字符 slug，例如 `desk-tray`，创建 `designs/desk-tray/`。
2. 用 `designs/pocket-lamp/codex-design-prompt.md` 作为提示模板，让 Codex 参考 `model_spec.schema.json` 和 `designs/pocket-lamp/model_spec.json`，把外观、真实尺寸、部件分解、材质/配色和装配位置写入新的 `model_spec.json`。不要只写自由文本；生成器需要机器可读参数。
3. 运行生成命令：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\generate-model.ps1 -Spec designs\desk-tray\model_spec.json
   ```

4. 打开生成的 `blueprint.svg` 检查比例和标注，再检查命令的验证结果。需要调整时修改规格并重新生成。
5. 确认 `web/public/models/desk-tray.glb` 存在。脚本会按 `id` 更新 `catalog.json`，并自动写入模型、manifest、验证报告和图纸的公共 URL，不需要手改前端源码。
6. 运行网站的 `pnpm build` 和 `pnpm test`，再在工作室中实际加载、摆放和缩放一次。

一个适合交给 Codex 的请求示例：

> 参考 pocket-lamp 的设计契约，新建 `desk-tray`。它是一只 28 × 18 × 2.5 cm 的圆角桌面托盘，拆分主体和防滑脚，使用暖灰色哑光材质；生成设计规格，然后运行管线并修复所有验证错误。

如果新物件需要生成器尚未支持的几何类型，应同时扩展 `build_model.py`，并保留旧规格的兼容性；不要在规格里偷偷引入生成器无法识别的字段。

## 网站操作

工作室启动时读取 `/models/catalog.json`，左侧“模型库”会自动出现 201 个管线交付资产，其中 200 件属于家庭资产库。可以按中英文名称、ID、分类或标签搜索，并在 10 个房间分类间筛选。单击“＋ 加入”会把实例放入当前目标房间；同一 GLB 可多次添加，每个实例都有独立房间、位置、旋转、缩放、可见性和锁定状态。目录卡片的“查看图纸”会在新标签页打开对应 SVG。“导入 GLB”支持点击选择或把 `.glb` 拖入页面，并会立即把本地模型加入当前场景。

视口与编辑操作：

- 左键轻点模型或在右侧“场景层级”中单击条目进行选择；左键拖动环绕相机、右键拖动平移、滚轮缩放。“重置相机”按钮会恢复默认视角。
- 工具栏的 `W` / `E` / `R` 分别切换移动、旋转、缩放。可以拖动三维操纵器，也可以在“属性”面板精确填写位置（米）、旋转（度）和缩放；“可见”控制导出与预览，“锁定”可避免误拖操纵器。
- `Ctrl/⌘ + Z` 撤销，`Ctrl/⌘ + Shift + Z` 重做，`Ctrl/⌘ + S` 保存场景 JSON，`Delete`/`Backspace` 删除选中实例。工具栏还提供撤销、重做、复制和删除按钮。
- 视口顶部可切换当前房间或整屋视图，并可在“摄影棚”“暖光”“夜景”间切换；这些操作只改变视图或预览环境，不修改源模型材质。

场景保存与交付：

- “保存场景”下载 schema v2 的 `object-studio.scene.json`，记录 10 个房间、稳定资产引用、灯光环境、相机和所有实例变换；“载入场景”支持严格校验 v2，并可迁移旧版 v1。缺失资产会明确报告，不会静默丢失。本地 GLB 二进制不会嵌入 JSON，因此仍需单独保留原文件。
- “导出场景 GLB”会等待全部模型模板载入，再按房间层级把所有可见实例及其变换打包为 `object-studio-scene.glb`。
- 本地导入只使用浏览器临时 URL，不会上传文件、写入服务器或自动更新 `catalog.json`；若它需要成为正式模型，应为其补齐设计规格并运行 Blender 管线。

浏览器不会反向覆写 `model_spec.json` 或单体 GLB。模型形体和材质的源头仍是设计规格与 Blender 生成器；若模型加载失败，先核对 catalog URL 与文件名大小写，再重新执行生成脚本并查看验证报告。

## 常见问题

**脚本提示找不到 Blender**

设置 `BLENDER_EXECUTABLE` 为真实的 `blender.exe` 绝对路径，或把 Blender 放进 `PATH`。路径含空格时保留引号。

**网站出现 404 或空模型**

确认 GLB 位于 `web/public/models/<slug>.glb`，`catalog.json` 条目使用 `/models/<slug>.glb`，然后检查浏览器控制台和生成脚本的验证结果。

**模型尺寸或落点不对**

检查规格单位、部件位置和总尺寸，不要在网站里用一个补偿性缩放掩盖源模型问题。修正规格后重新生成，保证图纸、GLB 与构建记录同步。

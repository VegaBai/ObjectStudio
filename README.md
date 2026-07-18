# 生活小物 3D 生成管线

这个仓库把“描述一个生活小物”串成一条可重复执行、可版本管理的生产链：Codex 编写参数化设计规格，Blender 在无界面模式下生成真正的网格与材质，管线导出并校验 GLB，Three.js 工作室再把交付模型加入可交互的三维场景。

网站现在以真实户型规划为主：米制 Floor Plan 定义多楼层、房间多边形、墙、门窗和固定设施；房型推断器决定布置模板，家具规划器用 OBB、门扇摆动区、门口通道和窗台高度生成无穿插方案。用户可给单个房间或全屋换版、指定模型与米制位置、锁定家具，并让手动尺寸在后续换版中保持不变。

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
                        米制 Floor Plan + 约束式家具布置 + Three.js 剖切预览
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
│  ├─ app/                     # 户型 schema、家具规划器与 React/Three.js 工作台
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

工作台启动时读取 `/models/catalog.json`，把 200 件 Blender 5.2 家庭资产作为自动布置与人工指定模型的候选库。当前仓库附带的 `DEMO_FLOOR_PLAN` 只用于验证两层米制流程，并在界面和数据源中明确标为非用户房屋；真实项目应把 PDF 图纸归一化成通过 `parseFloorPlan` 校验的 Floor Plan JSON，不能用演示尺寸冒充实际比例。

户型与换版：

- 左侧切换真实楼层和动态房间实例；同一种房型可以出现多次，不再把“卧室”当成唯一房间 ID。
- 房间类型优先使用图纸标签与固定设施，其次结合面积、形状和连接关系推断；界面显示置信度并允许人工覆盖。
- “只给这个房间换一版”只重排当前房间；“全屋换一版”遍历全部楼层。两者都使用稳定 seed，因此测试与问题复现是确定性的。
- 自动布局要求家具 OBB 全部位于房间多边形内，默认保持 5 cm 边缘净空，不进入 90° 内开门扇和 0.9 m 门口通道。占用窗墙带的家具还必须满足 `家具高度 + 0.05 m <= 窗台高度`。
- 床架/床垫、浴室柜/台盆、电视柜/电视等显式支撑组合可合法接触；普通家具之间仍禁止边缘穿插。

家具编辑：

- 在三维视口中点击家具，使用 `M / R / S` 移动、旋转或缩放；右侧可精确填写世界长宽高、X/Y/Z 米制坐标和角度。
- “锁定摆放位置”会让单房和全屋换版完整保留该实例。手动修改过尺寸的实例即使未锁定，也会保留模型、位置、世界尺寸和 scale，只尝试新的 Y 轴旋转。
- “指定家具”可从当前房型资产池中加入具体 GLB；选中实例后还可在同一语义角色内指定模型或款式。
- 手工移动可能制造冲突，因此每次编辑后都会重新运行布局校验，并在右侧报告越界、挡门、窗下超高或家具穿插。

项目保存与交付：

- “保存项目”下载 schema v3 的 `.objectstudio-house.json`，包含完整 Floor Plan、全部楼层家具、布局 seed、位置锁和手动尺寸。
- “载入户型 / 项目”既可载入纯 Floor Plan JSON，也可恢复 schema v3 项目；严格校验比例、引用、墙拓扑、开口和门的内开关系。
- “导出 GLB”会独立重建所有楼层的地板、按门窗切开的墙段、内开门、窗、屋顶和全部家具，而不是只导出当前正在编辑的楼层。
- “预览剖切”从相机向当前观察目标采样，只隐藏挡住视线的前墙和屋顶片；退出或移动相机时会恢复原结构，隐藏状态不会写入项目 JSON。

浏览器不会反向覆写 `model_spec.json` 或单体 GLB。模型形体和材质的源头仍是设计规格与 Blender 生成器；若模型加载失败，先核对 catalog URL 与文件名大小写，再重新执行生成脚本并查看验证报告。

## 常见问题

**脚本提示找不到 Blender**

设置 `BLENDER_EXECUTABLE` 为真实的 `blender.exe` 绝对路径，或把 Blender 放进 `PATH`。路径含空格时保留引号。

**网站出现 404 或空模型**

确认 GLB 位于 `web/public/models/<slug>.glb`，`catalog.json` 条目使用 `/models/<slug>.glb`，然后检查浏览器控制台和生成脚本的验证结果。

**模型尺寸或落点不对**

检查规格单位、部件位置和总尺寸，不要在网站里用一个补偿性缩放掩盖源模型问题。修正规格后重新生成，保证图纸、GLB 与构建记录同步。

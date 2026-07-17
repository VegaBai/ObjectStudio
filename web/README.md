# Object Studio

Object Studio 是生活小物 3D 生成管线的浏览器工作台。它读取 `public/models/catalog.json`，用 Three.js 加载 Blender 管线交付的 GLB，并允许把同一模型多次加入场景、选择、移动、旋转、缩放、复制、隐藏或锁定。

## 本地运行

需要 Node.js `>=22.13.0` 与 pnpm `11.9.0`。

```powershell
pnpm install
pnpm dev
```

质量检查：

```powershell
pnpm lint
pnpm test
```

`pnpm test` 会先执行生产构建，再检查服务端渲染、模型目录、GLB 文件头和验证报告。

## 模型资产

正式模型位于 `public/models/`：

- `catalog.json`：网站读取的资产目录。
- `<slug>.glb`：可直接加载的二进制 glTF 2.0 模型。
- `<slug>.manifest.json`：生成记录与哈希。
- `<slug>.validation.json`：尺寸、网格、材质与落地面的验证结果。
- `<slug>-blueprint.svg`：同一设计规格生成的技术图纸。

不要手动改写 GLB 或 catalog；应在仓库根目录修改 `designs/<slug>/model_spec.json`，再运行 Blender 生成脚本。

## 场景操作

- `W` / `E` / `R`：移动、旋转、缩放。
- `Ctrl/⌘ + Z`：撤销；`Ctrl/⌘ + Shift + Z`：重做。
- `Delete` / `Backspace`：删除选中对象。
- “保存场景 / 载入场景”：往返 Object Studio JSON。
- “导出场景 GLB”：把当前可见实例和变换合并为一个 GLB。
- “导入 GLB”：仅在当前浏览器会话中使用本地模型，不会上传文件。

完整的 Codex → Blender → GLB → Three.js 管线说明见上一级仓库的 `README.md`。

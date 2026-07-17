# Object Studio 家具自动补货

当户型布局校验报告 `missing_core_role` 时，网站可导出一个去身份化的 `object-studio.asset-shortage.json`。补货单只包含家具语义角色、变体数量和可选尺寸约束；不会包含户型名称、房间 ID、地址、图纸或校验消息。

补货管线按以下顺序执行：

1. `pipeline/collection/compile_replenishment.py` 用 household-200 的受控造型模板和配色生成参数化 `model_spec`。
2. `scripts/replenish-assets.ps1` 调用 Blender 5.2 生成真正网格及设计图纸。
3. 每个模型导出并验证 `.glb`、manifest、validation 和 blueprint。
4. 通过验证的记录按稳定 id 合并进 `web/public/models/catalog.json`，Three.js 规划器随即可以把紧凑款作为同语义角色的候选模型。

运行通用示例：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File .\scripts\replenish-assets.ps1 `
  -Requests .\designs\household-replenishment\request.example.json `
  -BlenderExecutable "C:\Program Files\Blender Foundation\Blender 5.2\blender.exe" `
  -Parallelism 2
```

仅生成和检查模型规格时增加 `-CompileOnly`。完整请求格式见 `pipeline/collection/asset-shortage.schema.json`。

真实户型导出的补货单应保存在已忽略的 `work/` 目录。可以提交最终去身份化的模型规格与 GLB，但不要把原始 PDF、地址或私有项目 JSON 放进公开仓库。

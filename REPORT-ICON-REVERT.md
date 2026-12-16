# Folder 图标回退

- 将 `c4dd44d` 修改的 6 个 favicon 文件逐字节恢复到父提交 `870b802`，覆盖 SVG、ICO 及 16×16、32×32 的浅色和深色 PNG。功能代码与配置保持原样。
- 核查全仓图标引用。Nuxt 标签页图标的路径、尺寸和配色匹配实际文件，ICO 内嵌图像与两张浅色 PNG 一致。应用页眉和登录页的 logo 资产已与父提交一致。仓库中没有 Apple Touch 图标或 Web App Manifest 文件及引用。
- 图标专项校验与 `git diff --check` 通过。`pnpm test` 共 297 项，全部通过。

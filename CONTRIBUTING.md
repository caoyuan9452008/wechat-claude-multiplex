# 贡献指南

欢迎贡献！

## 开发环境

- Node.js >= 22
- `npm install` 安装依赖
- `npm test` 运行测试（46 个）
- `npm run typecheck` 类型检查

## 提交规范

使用 conventional commits 格式：
- `feat:` 新功能
- `fix:` 修复
- `docs:` 文档
- `test:` 测试
- `chore:` 维护

## 提 PR 前

1. `npm run typecheck` 通过
2. `npm test` 全部通过
3. 新功能请附带测试

## 已知的待办（欢迎认领）

- [ ] `WeworkAdapter` 企业微信适配器
- [ ] 日志轮转
- [ ] 托盘图标 GUI
- [ ] `notify` 工具（Claude 主动推送）
- [ ] E2E 测试（真实子进程 spawn）

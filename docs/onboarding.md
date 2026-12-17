# Pwiki 首次使用验收

这套流程以 1.5.0 的 Git 版本为基线。以下变更尚未发布到 npm，不要拿现有的 npm 1.5.0 对照新命令。

| 路径 | 完成条件 | 已验证 |
| --- | --- | --- |
| 关键词首查 | 从全新目录索引 Markdown，返回原文和行号 | 实际安装候选 tarball，中文关键词成功；安装树里没有 Transformers、ONNX Runtime 或 Sharp |
| 可选语义 | 在同一安装目录加装运行库，再启用模型并刷新 | 使用已有本地 BGE 模型，生成向量后返回带内容哈希的原文；未安装运行库时提示如何补装，不下载权重 |
| 本地 Agent | 生成的配置启动真实 stdio MCP，并检索到可核对的原文 | CLI/SDK 实测；未命中不会写客户端配置；现有设置保留、原文件备份、不同 Pwiki 条目拒绝覆盖 |
| Docker HTTPS | 预检通过，匿名请求被拒，有授权的客户端得到原文引用 | 实际构建网关并运行隔离 Compose；证书验签、回环监听、授权读写、非 root 和容器重建后的纪要恢复通过 |
| Docker Worker | 入库后的 Markdown 可被在线网关查询，旧纪要提示复核 | 离线导入、OCR 副稿未入库、文档修订后索引更新均通过；离线向量 Worker 以 768 维本地模型生成向量，重复任务复用结果 |

## 复测入口

```bash
npm ci
npm test
bash ops/test-onboarding-pack.sh
node --test deploy/preflight.test.mjs
docker build -t pwiki-mcp:local -f deploy/Dockerfile .
bash deploy/smoke.sh
```

Linux Node 24 上，`npm test` 使用本地 BGE 通过 109 项，部署预检通过 4 项。测试模型变量、Worker 镜像构建和可选 Docker 验收见 [工作栈说明](../ops/README.md)。

## 验收边界

- 本地 MCP 验证不替代真正 Agent 客户端里的首条引用。客户端重连后仍应问一次自己的 Markdown。这里只自动合并用户明确指定的严格 JSON 配置，TOML 和 JSONC 仍走客户端自己的配置方式。
- Windows 实机、第三方客户端的具体界面、物理手机跨网和生产身份提供方未做本轮实测。首次部署先用随附合成环境，不更改生产 TLS 或授权策略。

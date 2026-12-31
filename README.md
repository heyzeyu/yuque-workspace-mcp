# Yuque Workspace MCP

区分身份验证失败、空间选择和资源可见性。提交结果不明时按目标回读。

<img src="plugins/yuque-codex-bridge/assets/yuque.png" width="80" height="80" alt="语雀" />

在 Codex 里搜索语雀知识库、追踪文档版本、整理小记，或只改动文档中的一个章节。这个第三方插件集成语雀官方 CLI、Skills 和 MCP 操作。

**0.2.3** · 6 项官方技能和 1 项入口技能 · 17 条只读命令 · 5 个 MCP 工具

普通查询直接运行插件管理的 `yuque-open-cli`。小记、画板、YMD 分节和写入使用 MCP。写入先生成本地预览，确认后再提交。全程只需安装一个插件。

本版恢复 6 项语雀官方技能适配版的完整描述，保留现有命令映射和写入确认流程。

## 安装

需要 Codex、Node.js 20 或以上和 npm。可以在 Codex 的插件商城添加本仓库，或使用终端。

```sh
codex plugin marketplace add https://github.com/heyzeyu/yuque-workspace-mcp.git --ref main
codex plugin add yuque-codex-bridge@yuque-workspace-local
```

如果从 ZIP 安装，完整解压到固定目录，保留隐藏目录 `.agents`。在仓库根目录运行 `codex plugin marketplace add .`，再执行上面的第二条命令。若已从其他市场安装，只启用一份，避免重复注册 `yuque_workspace`。

## 首次使用

在[语雀个人令牌页](https://www.yuque.com/settings/tokens)按需申请权限，给启动 Codex 的环境配置 `YUQUE_TOKEN` 或 `YUQUE_PERSONAL_TOKEN`，前者优先。不要将令牌提交到仓库、写入命令参数或发到对话中。切换账号、站点或环境变量后重新启动客户端。插件不会读取浏览器 Cookie 或其他插件的凭据。

默认站点是 `https://www.yuque.com`。使用团队空间时设置 `YUQUE_HOST`，也支持 `YUQUE_API_BASE_URL`。仅向配置的语雀 HTTPS 站点发起请求，不跟随重定向。文档链接不会改变授权站点。

新开一个 Codex 对话，选择「语雀 Workspace」，下面是三种常见用法。

- 「在语雀搜索部署流程，给出原文链接。」
- 「按已发布版本汇总这个知识库最近一周的变化。」
- 「把这段讨论整理成语雀会议纪要，先给我预览。」

首次执行 CLI 时，插件使用 npm 按锁文件安装官方 `yuque-open-cli 1.1.0` 到 `~/.cache/yuque-codex-bridge`，禁用安装脚本，并校验包完整性和已安装文件摘要。后续复用已校验的缓存。可以用 `YUQUE_BRIDGE_CACHE_DIR` 设置独立缓存目录。MCP 启动和本地连接检查不触发下载。

从仓库根目录可手动验证或预安装。

```sh
cd plugins/yuque-codex-bridge
node scripts/setup.mjs status
node scripts/setup.mjs install-cli
node scripts/setup.mjs cli --version
node scripts/setup.mjs verify
node scripts/setup.mjs cli search "部署流程" --type doc --page 1
node scripts/setup.mjs cli doc get team/manual start
```

`status` 仅检查本地状态，`verify` 只请求当前用户并返回验证状态。示例中的 team、manual 和 start 需要替换为真实标识。若已预热插件的 npm 缓存，可执行 `node scripts/setup.mjs install-cli --offline` 离线安装。校验失败时将停止运行，请检查缓存来源或改用全新的缓存目录。

全部命令、操作映射和调用示例见[入口技能](plugins/yuque-codex-bridge/skills/yuque-workspace/SKILL.md)。


## 能力和边界

| 入口 | 行为 |
| --- | --- |
| `node scripts/setup.mjs cli` | 17 条官方只读命令，覆盖搜索、知识库、目录、文档、版本、团队及统计，默认输出 JSON |
| `get_yuque_workspace_status` | 查看凭据来源，`verify=true` 才联网 |
| `describe_yuque_operation` | 提供 14 个读取和 15 个写入操作的名称或参数定义 |
| `read_yuque_operation` | 读取 YMD、章节、小记、画板等，覆盖部分常规查询 |
| `preview_yuque_write` | 本地校验目标和参数，生成 10 分钟内一次有效的预览。最多保留最近 16 份，每次工具输入最多 2 MiB |
| `commit_yuque_write` | 明确授权后传 `preview_id` 和 `confirmed=true`，校验站点与凭据。已使用、过期、换账号或服务重启后的预览不能提交 |

新建文档时官方处理器优先通过 YMD 创建，若接口返回 404 可能回退到旧版接口，随后尝试加入目录根。请回读文档和目录确认。目录追加失败时应仅核对目录，避免重复建文。章节修改需要当前 `content_hash`，冲突后先回读。归档小记需按官方 API 规则重传原内容，读不到完整内容时插件中止。写入超时、网络错误或回执不明时先核实结果。

写入授权基于用户指令和工具调用确认，预览用于防止改参、换账号和重复提交。安装插件不会对语雀执行写入。实际访问范围仍取决于语雀账号和令牌权限。

## 来源与维护

- 首次安装 [yuque-open-cli 1.1.0](https://github.com/yuque/yuque-open-cli/tree/07e57f606f0d7130961e74ee8719ae7bcd993218)，只读命令使用其原生解析器。团队知识库创建、两项删除及两项成员管理调用该版本原生 API 方法，均通过 MCP 的写入入口。
- 复用 [yuque-mcp 1.3.1](https://github.com/yuque/yuque-mcp-server/tree/f1e439a2d2d8c9def8df2e74824a117102fe9d3f) 的 24 项操作、参数校验、YMD 处理和客户端。通过 MCP SDK 的 stdio 传输接入 Codex。
- 引入 [yuque-ecosystem 的 6 项技能](https://github.com/yuque/yuque-ecosystem/tree/433be8edb3e71ad81ba1e90f6988e588541c99d6/skills)，保留参考资料。增加中文触发说明、命名空间及调用规则，按当前包修正新建 YMD 文档说明。另有一项本地入口技能。图标取自同一提交的 `website/public/favicon.png`。插件代码采用 [MIT 许可](LICENSE)。第三方声明在 [NOTICE](plugins/yuque-codex-bridge/NOTICE.md) 中。

MCP 的依赖和所用客户端方法已打包在 `vendor` 中。重建技能需要 Python 3 及原始技能归档。下面从项目根目录开始。技能导入器会校验来源文件摘要。

```sh
(cd build && npm ci --ignore-scripts --no-audit --no-fund && npm run build)
curl -fL https://codeload.github.com/yuque/yuque-ecosystem/tar.gz/433be8edb3e71ad81ba1e90f6988e588541c99d6 -o skills.tgz
python3 build/import-skills.py skills.tgz
(cd plugins/yuque-codex-bridge && node scripts/setup.mjs install-cli && node --test)
```

测试使用模拟传输和隔离环境，不会在真实语雀中创建、修改或删除资料。

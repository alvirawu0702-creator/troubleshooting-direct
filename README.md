# 排障流后端 V1.2

## 在 Railway 部署工作台

仓库根目录包含工作台页面、Node.js 服务和数据库迁移。Railway 自动识别根目录的 `Dockerfile`。两项服务的启动和健康检查设置分别保存在 Railway 服务设置中，工作台登录入口为 `/admin/`。

1. 在 Railway 项目中添加 PostgreSQL 服务，再创建一个连接此 GitHub 仓库的 Web 服务。选择要部署的分支，根目录使用仓库根目录。
2. 为 Web 服务挂载一个路径为 `/data` 的 Volume，保持单实例。在设置中生成 Railway 公网域名，或绑定自己的 HTTPS 域名。Railway 会注入 `PORT` 和卷的实际挂载路径。[Railway 卷文档](https://docs.railway.com/volumes)
3. Web 服务沿用镜像默认启动命令，将 Healthcheck Path 设为 `/healthz`。按下表设置服务变量后部署。容器启动时执行数据库迁移。Railway 收到健康检查的成功响应后开始切换流量。[Railway 健康检查](https://docs.railway.com/deployments/healthchecks)
4. 打开该域名下的 `/admin/`，选择「账号密码登录」，使用 `admin` 和设置的初始密码登录。可在「系统设置」中配置 GLM、飞书连接和审批流程。飞书登录的重定向地址是此 HTTPS 源加 `/admin/auth/callback`，卡片回调地址是同一源加 `/admin/feishu/card-callback`。

| Web 服务变量 | 用途与取值 |
| --- | --- |
| `DATABASE_URL` | 引用 PostgreSQL 服务的私网连接串。数据库服务名为 `Postgres` 时可填写 `${{Postgres.DATABASE_URL}}`。 |
| `ADMIN_INITIAL_PASSWORD` | 首次建库时为管理员设置独立的 16–128 字符强密码，保存在 Railway 变量中。已建账号通过后台修改密码。 |
| `APP_ORIGIN` | 使用自定义域名时填写工作台完整 HTTPS 源。使用 Railway 分配的域名时由 `RAILWAY_PUBLIC_DOMAIN` 提供。 |

需要导入外链图片时，用同一仓库创建名为 `media-fetcher` 的私网服务。将 Custom Start Command 设为 `node src/media-fetcher.ts`、Healthcheck Path 设为 `/healthz`，并设置 `MEDIA_FETCHER_HOST=::` 和 `PORT=8091`。为两个服务配置相同的 `MEDIA_FETCHER_TOKEN`（随机生成，至少 32 个字符），并为 Web 服务设置 `MEDIA_FETCHER_URL=http://media-fetcher.railway.internal:8091/fetch`。素材服务只需要私网连接和专属令牌。[Railway 私网文档](https://docs.railway.com/networking/private-networking)

PostgreSQL 保存知识、流程、版本和审核记录，Web 服务卷保存原文、素材和工作台的加密配置。全新部署从空资料库开始。备份和迁移需要同时涵盖数据库与卷。从 Windows 本机迁移时，飞书、GLM 和网站发布签名配置需要通过目标环境重新配置。面向车主的 Field Guide 网站独立部署，网站同步还需要对应站点的发布签名配置。

## 工作台界面规范

后台操作按钮统一在所属区域右对齐。同组的主操作位于最右侧，窄屏换行后仍靠右。新增或调整管理页面时，按[工作台 UI 设计规则](admin/AGENTS.md)检查表单、列表、编辑器和弹窗。

## 发布到 Field Guide

资料库支持搜索流程名称或原文标题，也可以同时按适用车系和发布状态筛选。页脚显示符合当前条件的总数。编辑者和管理员可以从资料库或流程编辑器选择发布方式。编辑器会先保存当前改动。

- **直接发布**会冻结当前修订，在同一事务中生成发布版本并更新活动版本。系统记录发布人和发布方式，随即触发网站同步。此方式无需飞书审批配置。
- **技术审核发布**会冻结当前修订，根据「系统设置 → 审批流程」向飞书审核人发送预览和审批通知。达到本次或签或会签的通过条件后，系统立即生成发布版本并触发网站同步。退回后可继续编辑。

在编辑器点「适用系列」，在弹窗中选择一个或多个系列并保存草稿。发布时所选的系列将列出这篇流程，未选车系的流程也可通过独立页面访问。调整已上线流程的系列时，请编辑新版本并选择发布方式。

管理员可在行末禁用整篇流程。禁用立即阻止本机公开接口读取该篇，网站收到下一次同步后移除车系目录条目，并停止向旧链接提供正文、步骤和素材。禁用期间仍可编辑和审核，直接发布前需先启用流程。已有活动发布版本时，「恢复发布」会在下一次同步后恢复该版本。尚无发布版本时，「启用」只恢复可用状态。

管理员在知识列表行末点「删除」可查看受影响的排障流名称，以及哪些流程已发布或也关联了其他知识。确认后，工作台一并删除这些流程的草稿、审核记录和发布版本，保留删除操作的审计记录。旧发布地址在本机立即失效，已同步到网站的版本会在下次同步成功后下架。知识或关联范围发生变化时，需要按更新后的清单重新确认。删除后无法在工作台恢复。

两种方式均在本机发布事务完成后立即启动 Hostinger 同步。网站接收版本后对读者生效。工作台运行期间约每 15 秒核对站点状态，网络中断后自动重试。已同步的内容存储在站点服务中，车主阅读时无需工作台在线。版本回滚、下线和撤回也在工作台联网运行时同步。

专业维修步骤的公开展示需要网站分步阅读器支持 `readerVersion: 2`。阅读器升级后，工作台会用已发布的快照补齐站点中的步骤，保留原发布号、文章链接和启用状态。已有快照中保存了这些步骤的文章可以直接同步，无需再次调用 GLM 或送审。

工作台使用保存在资料库加密设置中的专用发布私钥签名。站点在 Web 根目录之外保存已发布的分步指引，包括专业维修步骤的操作说明、分支及获准公开的素材。站点按当前步骤验证答案和素材权限。原始文档、内部素材及审核说明保存在工作台。数据库备份应包含本机资料库及加密设置，站点备份应包含服务账号私有目录内的 `.segway-ninebot-field-guide/published.sqlite`（使用 SQLite 在线备份，或在服务关闭后备份数据库及 WAL）。

Node.js / TypeScript 服务为 Hostinger 车主页、编辑工作台和工程师图提供 API。每次发布对应一份冻结快照。发布事务同时登记车主摘要、工程师图和活动发布号。车主操作正文由服务端根据已确认的答案逐步返回。

## 进入配置后台生成排障流

在工程目录运行 `npm ci` 和 `npm run admin`，打开[排障流配置后台](http://127.0.0.1:3002/admin/)。

关联排障流直接使用知识详情里的「知识标题」。保存新标题后，排障流列表、草稿、审核预览、车主页面和维修端均显示新名称。已同步到外部网站的排障流会在下一次成功同步后更新标题，沿用原发布地址和步骤。改名只需保存知识一次。

1. 打开[知识库](http://127.0.0.1:3002/admin/#knowledge)并选择「新建知识」。在同一编辑器内粘贴网页或 HTML，或点击「导入 Word」直接导入 .docx。核对标题、正文与媒体，选择一个主分类后保存。首次保存分配知识 ID，有效修改生成新修订。在知识详情点击「创建排障流」，也可从「排障流」选择启用的知识。GLM 按所选修订读取全文，本地规则生成可供编辑者使用。生成后从「查看排障流」重新进入，或在关联流程中创建新草稿。
2. 流程说明显示在画布上方。在左侧流程图上点选步骤，右侧可修改标题、操作说明、判断问题和按钮。调整按钮文案或目标步骤时，连线会同步更新。每篇知识默认维护一条流程。管理员禁用知识后仍可编辑原文和查看历史，禁止首次生成与再生成；已发布流程下架请在排障流列表使用「禁用」。知识库 API 的连接与鉴权参数位于「系统设置 → 知识库 API」，本期仅保存配置。
3. 在「系统设置 → 模型配置」填写智谱开放平台的 API Key 和模型名称。配置保存在当前工作区，Windows 使用当前系统账户保护加密密钥。从排障流列表点击「生成编排」，或在模型设置中点击「打开生成编排」，即可查看和配置全文生成工作流。[后台生成编排](http://127.0.0.1:3002/admin/#workflow)
4. 登录页显示所属组织「Melody吴小贤」，默认选中「飞书登录」。企业配置完成前，在本机切换到「账号密码登录」，使用初始管理员 `admin` 登录。管理员可在「系统设置 → 账号管理」新建账号、修改密码、配置编辑者或管理员权限，以及停用账号。初始管理员口令仅用于本机直连，改为新密码后可在已配置的 HTTPS 后台登录。
5. 在飞书开放平台的企业自建应用中登记后台显示的登录回调地址，默认是 `http://127.0.0.1:3002/admin/auth/callback`。在「系统设置 → 飞书连接配置」填写 App ID、App Secret 和 Tenant Key，用要担任管理员的飞书账号完成授权。绑定后，成员可通过飞书登录，管理员可在飞书设置中授权同事编辑。[飞书网页登录示例](https://github.com/larksuite/lark-samples/blob/main/web_app_with_auth/python/README.zh.md)

默认数据目录为 `.data/local-admin`，其中包含数据库、原文素材和加密设置。可用 `LOCAL_ADMIN_DATA_DIR` 指定固定位置。更改 `ADMIN_PORT` 会保留资料库，已启用飞书时需同步更新登录回调。升级会继续使用已有的单个 `pg-端口` 数据库。备份时先停止后台，复制整个数据目录。Windows 加密设置依赖原系统的运行账户。

也可通过服务端环境设置 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_TENANT_KEY` 和首次管理员的 `FEISHU_ADMIN_OPEN_ID`，默认使用后台当前的回环地址。如通过 HTTPS 反向代理访问，可设置 `APP_ORIGIN` 为访问源，并在飞书登记该源下的 `/admin/auth/callback`。资料库与绑定的租户及应用关联。

## 用本地工作台做飞书审核

1. 自测时，在企业自建应用的「安全设置 → 重定向 URL」登记 `http://127.0.0.1:3002/admin/auth/callback`。通过「系统设置 → 飞书连接配置」填入该应用的 App ID、App Secret 和企业 Tenant Key，点击「验证并启用飞书」。在同一浏览器使用目标企业的账号完成授权，首位管理员 Open ID 为选填项。出现企业不匹配时核对 Tenant Key 与当前所选企业，出现管理员不匹配时核对该应用下的 Open ID。
2. 在飞书开放平台启用应用机器人，开通以应用身份发消息（`im:message:send_as_bot`）及以用户身份搜索组织成员（`contact:user:search`）的权限。发布应用版本，使审批人处于应用可用范围内。
3. 团队使用时，在「系统设置 → 飞书连接配置」填写审批人和飞书都能访问的 HTTPS 后台地址。在开放平台登记新的登录重定向 URL，在「事件与回调 → 回调配置」订阅 `card.action.trigger`，请求地址为后台地址加 `/admin/feishu/card-callback`。在工作台保存开放平台给出的 Verification Token 和使用的 Encrypt Key。本机回环地址只适合同机预览。
4. 在「系统设置 → 审批流程」搜索并添加本企业成员。首次需要授权通讯录时，使用当前管理员账号授权。选择或签（任一人通过）或会签（全部通过），保存后对新的送审生效。任一人不通过会退回该修订。
5. 在资料库或编辑器选择「技术审核发布」。审核消息中的「预览」打开该次送审的冻结版本。已配置交互回调时，审批人也可在飞书卡片上直接通过或不通过。手机和桌面的弹窗取决于收件人的飞书通知设置。
6. 预设流程收到最后所需的一票后，工作台在同一事务生成批准版本并更新活动版本。网站接收成功后，审核详情显示「网站已上线」和「查看网站页面」。新版本会列入已选车系目录。新批准的无车系版本可用独立页面访问，历史未公开的无车系内容维持原有可见范围。公共页面路径为 `/guides/{slug}/`。

## 在本机试走一条流程

使用 Node.js 22.18 或以上版本，在本目录执行以下命令。

```sh
npm ci
npm run demo
```

示例仅监听本机，默认端口为 3000。它在临时数据库中创建一份模拟审核的“14 号报警”样本，打印流程入口、版本摘要与切步地址。示例中的车型、审核人和服务链接供联调使用。退出后再次启动会创建新的版本号。

保持示例运行，在本目录的另一个终端执行 `npm run preview`，打开[本地排障试走页](http://127.0.0.1:3001/troubleshoot/alarm-14)。页面从正在运行的示例读取实际发布版本，可以点选答案、返回改选。可用 `PREVIEW_PORT` 更改页面端口；示例后端改用其他端口时，将试走页的 `DEMO_API_PORT` 设置为该端口。

以下 PowerShell 命令可走到“配置无法确认，转售后”分支。

```powershell
$entry = Invoke-RestMethod http://127.0.0.1:3000/api/public/flows/alarm-14
$resolveUrl = "http://127.0.0.1:3000/api/public/releases/$($entry.releaseId)/steps/resolve"
Invoke-RestMethod $resolveUrl -Method Post -ContentType application/json -Body '{"answers":[]}'
Invoke-RestMethod $resolveUrl -Method Post -ContentType application/json -Body '{"answers":[{"stepId":"switch","actionId":"switch-unknown"}]}'
```

完整样本在 `samples/alarm-14.json`。它包含已知／未知车型、密码或 NFC 前提、仪表观察、经确认的结束条件、专业节点和售后去向。编辑或实施时应以真实知识原文和本组织技术审核决定为准。

## 启动可保存数据的服务

将 `.env.example` 复制为 `.env`，按环境填写实际配置。

| 场景 | 启动方式 | 数据位置 |
| --- | --- | --- |
| 单机开发 | `npm start` | 默认使用 `.data/postgres` 下的 PGlite 及 `.data/objects`。API 进程内运行任务轮询器。 |
| 测试或生产 | 配置 `DATABASE_URL`，执行 `npm run migrate`，然后分别启动 `npm start`、`npm run worker` | PostgreSQL 保存版本、审核、任务及事件。S3 私有桶保存原件与不可变素材。 |
| 远程素材 | 在限制出站网络的服务环境执行 `npm run media-fetcher` | API/worker 的 `MEDIA_FETCHER_URL` 指向该服务的 `/fetch`。两端注入相同的 `MEDIA_FETCHER_TOKEN`，至少 32 字符。 |

生产设置 `NODE_ENV=production`、`S3_BUCKET`、`AWS_REGION` 并注入 AWS 兼容凭据。自建对象存储通过 `S3_ENDPOINT` 配置。API 默认绑定 `127.0.0.1:3000`，可用 `HOST` 和 `PORT` 修改。应用以同源 HTTPS 反向代理对接站点。素材下载容器只需要下载令牌，出站防火墙应阻止访问内网、元数据、链路本地地址及非业务端口。应用对每次跳转重新解析并固定已校验的公网地址。运行健康检查为 `GET /health`，会实际查询数据库。

## 身份和运营配置

1. 在企业自建飞书应用中配置 `APP_ORIGIN/api/auth/callback` 为回调地址。服务端填写 `APP_ORIGIN`（完整 HTTPS 源，无尾斜杠）、`FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_TENANT_KEY`。一套实例及数据库服务一个企业租户。
2. 通过 `GET /api/auth/login` 发起登录。后端使用一次性 state、浏览器绑定和 PKCE，核对飞书组织标识。本组织用户首次登录获得 member 角色。
3. 数据库管理员按已核验的 open_id 配置首位管理员。之后用管理接口配置其他编辑、审核人以及停用状态。将下列两个占位符替换为实际值。
4. 管理端读取 `GET /api/auth/me` 返回的 `csrf`。所有管理写请求使用会话 Cookie、可信 `Origin`、`X-CSRF-Token` 和 `Content-Type: application/json`。无参数的 POST 可发送 `{}`。

```sql
INSERT INTO auth_members(tenant_key, open_id, roles)
VALUES ('<tenant_key>', '<open_id>', ARRAY['member','admin'])
ON CONFLICT (tenant_key, open_id) DO UPDATE SET roles=excluded.roles, active=true;
```

`FEISHU_NOTIFY_CLI` 指向现有消息 CLI 或与它对接的可执行适配器。worker 直接调用程序，参数为 `--recipient <open_id> --request-id <job_id> --message <正文>`。退出码 0 表示 CLI 确认完成，超时为 15 秒。适配器应按 request-id 去重。通知中的登录链接指向同一审核单。后台接口读取审核详情，前端可按此契约呈现审核页。

若前方启用共享 CDN，配置 `CDN_MODE=enabled`、`CDN_PURGE_CLI`。清理程序接受 `--release-id <id> --slug <slug> --request-id <job_id>`。源站读接口设置 `no-store`，撤回在清理任务执行前即生效。两类 CLI 的安装和服务身份由部署环境提供。

## 从导入到发布

以下路径均相对于 API 服务，字段区分大小写。配置工作台使用 `/admin/api/drafts/{id}/publish` 和 `/admin/api/drafts/{id}/reviews`，分别对应表中的直接发布和技术审核发布。两种方式都会将本次修订使用的工单、门店和配件地址绑定至快照。

| 顺序 | 接口 | 关键字段或返回值 |
| --- | --- | --- |
| 配置流程 | `POST /api/flows`，管理员 | `{slug,service:{ticket,store}}`，返回 `id`。可用 `PATCH /api/flows/{id}` 更新服务链接。 |
| 原文导入 | `POST /api/knowledge/imports`，编辑 | `kind` 为 text/html 时传 `title,content`；docx 时传 `title,filename,contentBase64`。传固定 `requestKey` 实现重投去重。返回 `id,jobId`。 |
| 核对来源 | `GET /api/knowledge/imports/{id}` | 检查 `state=ready`、有序 blocks、缺图 warnings、任务和生成结果。原件通过 `/original` 下载。 |
| 固定素材 | `POST /api/media`，编辑 | 提交 `alt,rights,audience`，以及 `sourceAssetId`、`contentBase64` 或 `url` 之一。返回不可变 `id,sha256`。转为 owner 素材需填写授权依据。 |
| 新建草稿 | `POST /api/flows/{flowId}/drafts`，编辑 | `{sourceId,graph}`，或 `{fromReleaseId}` 从同流程旧版复制；也支持 `{fromDraftId}` 从冻结稿重开修订。 |
| 保存／预览 | `PATCH /api/drafts/{id}`；`POST /api/drafts/{id}/preview` | 保存传 `{revision,graph}`。预览传 `{answers}` 并使用正式页的规则解释器。结构及条件问题返回 422 和可定位的详情。 |
| 直接发布 | `POST /api/drafts/{id}/publish`，编辑或管理员 | 提交 `{revision}`，成功返回 `id,releaseId,state,revision,publicationMode`。模式为 `direct`。同一账号重试该次发布返回原发布号。 |
| 技术审核发布 | `POST /api/drafts/{id}/reviews`，编辑或管理员 | 提交 `{revision}`，工作台按租户的预设审批人和方式创建审核快照与通知，满足通过条件后自动发布。独立 API 尚未配置预设的旧部署兼容显式 reviewers 字段。 |
| 审核 | `GET /api/reviews/{id}` 与 `POST /api/reviews/{id}/preview` | 编辑或本单指定审核人可查看冻结图、原文块和对应的车主路径，通过同审核单的 `/original` 下载冻结原件。 |
| 决定 | `POST /api/reviews/{id}/decisions`，本单指定审核人 | `{revision,decision:"approved"}` 或 `{revision,decision:"returned",reason:"…"}`。退回可附 `comments:[{stepId,text}]` 逐步定位问题，并恢复可编辑稿。管理员可向 `/cancel` 提交 `{revision,reason}` 撤单。 |
| 上线 | 预设审批自动上线，历史审核单由 worker 处理 `publish` | 预期活动版本代次匹配后，完整双端数据同时生效。超时、失败或旧任务均保留原活动版本。 |
| 回滚／下线／撤回 | `POST /api/flows/{id}/rollback`、`/offline`、`/withdraw`，管理员 | 带上从 `GET /api/flows` 获取的 `expectedActiveId`（取 active_release_id）、`epoch` 和 `reason`。回滚及撤回另传 `releaseId`；撤回活动版可传 `fallbackId`。 |

普通下线关闭新会话入口。已开始的会话仍可读原未撤回版本。存在风险的历史发布号须逐版撤回。版本冲突返回 409，重新读取活动指针，复核后再提交。投递、发布及缓存清理任务通过 `GET /api/jobs` 查看，失败后用 `POST /api/jobs/{id}/retry` 重试。管理操作记录在 `GET /api/audit`。

### 工作台 GLM 全文生成

工作台通过 `POST /admin/api/generations` 提交 `sourceId, method: "ai", requestKey, configId`，生成新版本时附上 `flowId`。服务端接单后立即返回 202 和任务标识。浏览器通过 `GET /admin/api/generations/{requestKey}` 查询状态，成功时自动打开对应草稿，失败时展示原因并提供返回原文的入口。原同步接口 `POST /admin/api/generate` 仍供已有调用方使用。

每次实际执行使用一次 GLM 推断。完整结果有可用步骤，但个别引文缺失或无法匹配时，相关步骤或按钮保留在草稿，标为待核对。编辑者可在右栏填写人工核对说明。缺少引文与编辑备注会保留给审批人判断，编辑可以直接送审。超出上下文、响应截断或结构无法识别时，任务保存失败原因，保留原文档。

全文生成时，只有“继续检查”按钮能写入观察结果。工单和门店按钮保留服务去向及显示条件，模型附带的空记录会自动移除，附带具体结果或步骤跳转时会标出按钮供编辑者核对。继续按钮上的有效记录按原样保存，已命名但取值无效的观察结果按“未知”处理，避免沿用此前的确认。观察记录的格式或名称无法识别时，该分支暂时指向停止步骤。编辑者可在待核对事项中查看原定的目标步骤，核实后在右侧按钮配置里修正去向。

当流程中有路径没有满足步骤前提，或某条路径的全部按钮都被条件拦住时，后台保存可编辑草稿并保留原条件。在「流程设置与待核对事项」中可以定位受影响的步骤和进入它的按钮。编辑者依据原文修订分支去向或该答案记录的事实，保存后后台会复查路径。历史任务继续使用其记录的提示词版本。

当前全文模板 `visual-1.9-full` 要求 GLM 在同一张流程图里保留基础检查和专业维修步骤，包括原文中的操作说明、素材、确认问题和分支。车主和维修人员均可按答案进入这些步骤。专业标记用于在车主界面的操作说明之前显示风险提示。原文明示的安全确认、工具准备和停止条件分别落实到对应步骤和分支。故障持续时按原文继续检查或转售后，原文明示检查正常结束时进入「排障完成」。不同分支冲突或原文不清时列为待核对。「已解决」仍要求技术审核确认结束条件。

GLM 在同一次调用中交付原文语种 `language`、带来源的操作说明和语义清单 `sourcePlan`。步骤、按钮及风险提示沿用文章语种。系统内置中、英、法、德、西、意、葡、荷、日、韩十种读者文案，其他语种可随版本冻结 `readerService` 翻译。旧版本按文章文本识别语种，缺少对应词条时使用英文。

操作说明保留段落、编号和项目清单。图片和视频按原文位置放进对应步骤。编辑者可以修改文字和素材位置，审核视图和车主端沿用同一顺序。视频文件、MP4 等直链和支持嵌入的平台视频在步骤内显示播放器，由用户手动播放。外部视频页无法嵌入时，原位置显示视频卡片和「在原站播放」按钮。普通补充教程按需打开。

内部素材展示给车主前须获授权。必需视频仅播放已审核的固定版本，文件缺失或校验失败时暂停该步骤并提供服务入口。打开旧稿时，后台根据已存原文和生成底稿补回能定位的素材，保留人工修改和删除记录。

在步骤右侧可以添加、修改、删除按钮。跳转按钮选择目标步骤。管理员在「系统设置 → 外部系统跳转配置」统一管理在线报修、服务门店和配件目录地址。所有工作台草稿中的工单、门店和购买按钮留空时都沿用相应的系统地址。填写了专属地址的按钮使用自己的地址。送审时会将地址写入版本快照。购买具体零件时优先使用商品页，SKU 选填。草稿中的服务入口可暂留空白，审批人可在预览中查看实际按钮状态。若安全前提或必需素材未满足，车主仍会进入停止指引。

新建文章默认使用九号美国服务入口和配件商城。[提交工单](https://service.segway.com/us-en/onlineRepair?pre_pg_id=svc) · [查找门店](https://service.segway.com/us-en/serviceCenter) · [购买配件](https://store.segway.com/parts)

已有成功全文底稿时，可在所选版本下方点「按新版规则另存草稿」。系统使用该版本的生成底稿及原导入快照创建同一篇流程的新草稿，模型调用数为零。已进行的人工修改保留在原稿。需要重新识别旧解析快照中缺失的内容时，可从原 Word 生成新版本。

### 配置全文生成工作流

编排画布的默认路径为「读取知识全文 → 生成排障步骤 → 校验排障路径 → 输出流程草稿」。管理员可以在 GLM 之前插入多个生成指令、增加条件分支并调整连线。条件支持中文、英文、原文含图片、原文含视频。一个条件有两个出口，可以在后续节点汇合。节点的位置用于排版，连线决定执行顺序。每次生成仍将完整原文发送给 GLM，命中路径上的补充指令按顺序生效。

例如，希望英文知识生成的步骤沿用原文编号，可以添加「原文为英文」条件，将成立出口连到包含该要求的指令节点，将另一出口直接连到 GLM。「试走编排」可用已保存的知识核对当前画布的预计路径和命中指令，无需模型额度。管理员保存后，新建的 GLM 全文生成任务使用新版本。已经开始的任务沿用登记时的编排，已有草稿保留原状。本地规则生成使用现有程序规则。

编辑者和管理员均可读取 `GET /admin/api/workflow` 和试走 `POST /admin/api/workflow/preview`。只有管理员可通过 `POST /admin/api/workflow` 提交当前版本号和有向图。服务端检查孤立节点、循环、未接出口及必需阶段，版本冲突时返回 409。最近一次成功的 GLM 草稿可回看当时使用的编排版本和实际路径。升级前的记录保留已有运行信息。

全文生成从发出请求到读完响应最多等待 4 分钟。使用 `glm-5.2` 全文生成时，输出上限为 32,768 tokens，推理强度为 `high`。刷新进度页只查询原任务。同一账号用相同参数重复提交正在执行的任务会共用结果。失败后，编辑者可返回原文手动开始新的生成。若服务重启时有未完成的任务，后台会标记中断并保留原件。

### 旧版百炼接口兼容

以下独立 API 用于原有百炼集成及其历史任务。工作台的「使用全文生成」调用上节的 GLM 接口。

默认由编辑手工建稿。数据负责人以管理员角色调用 `PUT /api/knowledge/imports/{id}/policy`，提交 `enabled,region,settingsVersion,accountReview,blocks:[{id,excerpts:[…]}]`。excerpts 为原文中的精确片段。仅提交已逐段核准外发、人工检查过人名等隐私信息的必要文字。服务端进一步处理可识别的联系方式、VIN、凭据和链接。禁用时提交 `{"enabled":false}`。

worker 对照 `BAILIAN_REGION`（beijing 或 singapore）和 `BAILIAN_POLICY_VERSION`，使用 `BAILIAN_API_KEY` 调用 qwen-plus。`POST /api/knowledge/imports/{id}/generations` 创建任务；每次执行及重试均重新检查授权与脱敏。生成建议位于原文详情的 `generations[].suggestion`，编辑采纳后作为 graph 建稿或保存。可选的 `BAILIAN_INPUT_CNY_PER_MILLION` 和 `BAILIAN_OUTPUT_CNY_PER_MILLION` 应填写实际账号费率，用于按 token 估算费用。

## 站点读取和统计

网站的 `/guides/{slug}/` 和本机的 `/troubleshoot/{slug}` 都按答案逐步展示已发布的流程。审核预览采用相同的分支规则。车主与维修人员可以使用同一个分步链接。进入标记为专业维修的步骤时，读者会先看到风险提示和原文安全说明，再阅读操作内容并选择下一步。经试点授权的门店工程师可从文章简介的「精简版」进入同一发布版本的流程图。

`POST /api/public/releases/{id}/steps/resolve` 接收 `{answers:[{stepId,actionId},…]}`。首次进入传空数组，返回 `kind,stepId,title,body,actions,media` 等当步字段。前端仅保存版本号和有序答案；返回改选时截断后续答案。页面恢复或重新可见时，先隐藏受限内容并复核。服务端返回 `acceptedAnswers` 时按该长度截短路径。必需素材只随已准入的步骤读取，向 `POST /api/public/releases/{id}/media/{assetId}` 传相同答案可取回字节。补充教程位于当步的 `supplements`。对于超时或离线，暂停操作并展示已知服务入口。

| 状态 | 站点处理 |
| --- | --- |
| 200 | `complete` 显示排障完成，`stop` 显示停止指引，`ticket` / `store` 使用冻结的对应网址，`resolved` 显示经核准的已解决结论。 |
| 404 | 流程、发布号或当前步的素材不存在。 |
| 410 | 版本已撤回，立即停用本地路径，使用响应的 `details.service` 提供售后入口。 |
| 422 | 答案断裂或不属于此版本，恢复到有效路径或重新开始。 |
| 503 | 流程暂不可用或依赖未就绪。入口下线时响应包含服务链接。 |

`POST /api/events` 接收 `{events:[…],traffic:"public"}`，每批 1–50 条。事件使用 `event_id,name,time,flow_id,release_id,session_id,visitor_id`（标识采用 UUID；禁用持久标识时 visitor_id 为空）。步骤和按钮事件另传 `step_id`、适用时的 `action_id` 及渲染该步的 `answers`。事件名为 flow_open、flow_start、step_view、action_click、resolved。上报失败不应阻止业务跳转。预览、审核、内部和测试分别传 traffic=preview/review/internal/test。速率预算按连接来源 IP 计算，反向代理部署时须按真实站点流量验证预算。

`GET /api/reports?from=YYYY-MM-DD&to=YYYY-MM-DD` 可追加 `flowId`、`releaseId`，按上海自然日查询近 90 日。步骤到达与按钮点击取同区间访客交集计算点击率；无持久标识的数据单列为会话。worker 定期清理超过留存窗口的原始事件。

## 验证

```sh
npm run check
npm test
```

默认测试使用独立内存 PostgreSQL 引擎，HTTP 用例监听临时回环端口，飞书和模型使用模拟服务。需要验证多连接事务时，设置 `TEST_DATABASE_URL` 指向专用测试库。测试账户需要创建 schema 的权限，各测试在独立 schema 运行并清理。

自动化用例覆盖草稿冲突、直接发布与送审竞争、重复发布、并发审批、发布中断、活动版本冲突、版本撤回、素材损坏、三态事实与结束条件、事件去重和按钮点击率算例。真实站点的标签页遮挡及恢复、企业身份与消息投递、生产对象存储、区域媒体可用性、完整十分钟压测与备份恢复需在目标环境验收。选择技术审核发布时，由配置的审核人对该修订作出审批决定。

## 本次开发验证记录

- Node.js 22.23.5 和独立 PostgreSQL 18.7 环境通过 TypeScript 检查及 28 项自动化测试。HTTP 测试完整执行导入、送审、批准、发布、取步和撤回，外部身份与通知采用测试替身。
- 真实“14 号报警”Word 原件仅在本机导入。共提取 91 个有序块，b18 和 b19 为两张图片，b33 为教程链接，b53 为 MP4 链接。解析警告为零；重复执行导入后仍保留两项图片素材。
- 本机 PostgreSQL、回环 HTTP 和无媒体样本下，20 个并发会话持续 25 秒，104,172 次请求全部返回 200。入口、摘要、受限步骤和事件上报的 P95 分别为 6.21、6.61、9.58 和 15.42 毫秒。启用 `REQUEST_LOG=1` 可在目标环境按路由记录耗时与状态码。


### 门店精简版试点

车主站和后端同时配置 `FIELD_GUIDE_ENGINEER_ENABLED=1` 开启试点。后端 `FIELD_GUIDE_ENGINEER_ORIGIN` 使用车主站完整 HTTPS origin。将该 origin 下的 `/api/engineer/auth/callback` 登记为已配置飞书应用的 OAuth 回调。变更环境变量后重启对应服务。迁移随服务启动执行，已有工作台会话继续使用原有身份范围。

Melody 管理员可使用已有工作台登录，在同源的 `POST /admin/api/settings/engineer-grant` 提交 `{"openId":"<飞书成员 open_id>","storeId":"<门店编码>","enabled":true}` 或 `false`，携带工作台会话的 CSRF 头和 JSON Content-Type；企业归属使用已绑定的飞书租户。通过独立 API 管理时，管理员在**后端域名**通过现有飞书流程登录，用 `GET /api/auth/me` 核对管理员身份并取得 csrf。保持同源管理员会话，发送 `PUT /api/members/{open_id}/engineer-grant`，请求头包括当前后端 Origin、`X-CSRF-Token` 和 `Content-Type: application/json`。请求体 `{"enabled":true,"storeId":"<门店编码>"}` 授予当前租户成员读取资格；`{"enabled":false}` 撤销资格并注销该成员的工程师会话。成功返回成员 ID 和生效状态。变更记录位于 `audit`（`action='engineer.grant'`），迁移创建的 `engineer_reader_grants`、`engineer_reader_stores` 与组织成员表共同恢复授权。首次授权会登记该门店；已暂停的门店继续保持暂停。管理端 `POST /admin/api/settings/engineer-store` 提交 `{"storeId":"<门店编码>","enabled":false}` 可以暂停整店已登录工程师的图和媒体，恢复时设为 true。独立 API 对应 `PUT /api/engineer-stores/{门店编码}`，请求体为 `{"enabled":false}`。

车主站仅代理 `/api/engineer/auth/{login,callback,me,logout}`、`GET /api/internal/releases/{releaseId}/engineer-view?slug={slug}` 和同版本的 `media/{assetId}?slug={slug}`。专用登录使用验证过的站内 `returnTo`，其值随一次性 PKCE 挑战保存在后端。成功的图响应包括 `flowId`、`slug`、`releaseId`、`graph`；服务器按快照核验文档归属、租户、成员与试点资格。发布新版后可继续读原发布号；禁用返回 404，撤回返回 410。图、媒体和兼容整图直链均启用相同的权限检查。`GET /api/engineer/auth/me` 返回工程师会话 csrf，注销使用同源 `POST /api/engineer/auth/logout`，带 csrf 请求头和 JSON 正文 `{}`。

真实开放前验证匿名（401）、普通组织成员（403）、获授权工程师（200）、错配版本/素材（404）、撤回图及素材（410）和关闭开关（404）。本地联调可将工程师 origin 指向固定的 `http://127.0.0.1:{端口}`，专用 cookie 仍使用 Secure 和 HttpOnly；生产必须使用 HTTPS。

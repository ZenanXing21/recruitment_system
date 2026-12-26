# 阶段 9 · 服务器与恢复演练

## 本机验收

1. 如刚更新依赖，在项目目录运行 `npm ci`。
2. 运行 `npm run test:stage9`，确认 HTTPS 模拟回调、备份恢复和服务端评分三项通过。
3. 用浏览器体验双角色时，运行 `npm run demo:sso`，打开 [本机模拟工作台](http://127.0.0.1:18768/)。

专项测试使用两个独立登录会话、临时证书、虚构资料和模拟模型。测试进程信任当次证书，系统证书库无需修改。实际培训宝联调和公司环境验收待授权进行。

## 服务器适配

| 项目 | 当前准备情况 |
| --- | --- |
| Node.js | Windows 本机验证 26.14.0。建议采用受维护的 Node.js 22.16+ LTS。备份使用 Node.js 的 SQLite Backup API。 |
| Python | 配置 `RESUME_PYTHON` 指向服务账号可执行的 Python，安装 `requirements-parser.txt`。Unix 默认调用 `python3`；本机 Windows 验证 Python 3.14.4 与 pypdf 6.18.0。 |
| 文档上传 | HR 通过浏览器多选，逐份传输。原件上限 50 MiB，Base64 JSON 请求上限 70 MiB。多人服务同时处理最多两份上传，检查文件类型和路径，保留获准下载及解析失败后的人工修正入口。 |
| OCR | 扫描 PDF 使用 Windows 本地 OCR。本机已从虚构的扫描 PDF 识别出文字。服务器系统或服务账号不支持时，用可检索 PDF 或在页面补录文本。Linux OCR 和 Windows 服务账号运行仍待验证。 |
| 数据与进程 | 多人模式可用 `RECRUITMENT_DATA_DIR` 指定绝对持久目录。SQLite、resumes 和 model.env 使用同一数据区。先采用单实例及本地磁盘；目录权限由服务账号配置，测试与生产分别挂载。 |
| 批量评分 | 多人模式由服务端评分并保存进度；性能更新后最多三条并发。任务可跨页面和服务重启查询，执行前复核提交人权限、模型地址、岗位及资料版本。超时或进程中断可人工重评，避免自动重发可能已经计费的调用。 |
| 外部连接 | 培训宝登录需出站 HTTPS。接入真实模型前由公司确认资料可外发的目的地与边界；模拟测试只在回环地址上运行。 |

内网服务器可按同机 HTTPS 反向代理方案准备。WorkBuddy 入口需另核实支持的 Node.js 版本、长请求和进程生命周期、Python/OCR，以及可独立备份恢复的持久目录。当前两种部署目标均待公司确认。 [Node.js SQLite Backup API](https://nodejs.org/download/release/v22.16.0/docs/api/sqlite.html#sqlitebackupsource-destination-options) · [SQLite WAL](https://www.sqlite.org/wal.html)

## 测试 HTTPS 与回调

1. 先确定实际测试域名、公司受信任证书、同机代理和监听端口。服务仍监听 `127.0.0.1`，启动命令是 `node src/server.js`。用服务管理器维护单实例和健康检查，预留时间让正在处理的文件和评分结束。
2. 将形如 `https://recruitment-test.example.internal/auth/callback` 的完整真实 URL 提交给 Lawrence 登记，确认形态 A 客户端与 A1 数值 `pxb_root_company_id`。示例域名仅用于说明。
3. 通过受限的服务配置注入 `NODE_ENV=production`、`PORT`、`RECRUITMENT_DATA_DIR`、`RESUME_PYTHON`、`PXB_CLIENT_ID`、`PXB_CLIENT_SECRET`、`PXB_REDIRECT_URI` 和 `PXB_COMPANY_ID`。保留客户端配置与备份的访问权限，回调查询参数和请求体不入日志。
4. 代理保留公网或内网 HTTPS 原始 Host（包括非默认端口）、Origin、路径和回调查询串。应用按登记 URL 固定校验 Host 与 Origin，忽略转发头。健康检查请携带同一 Host；性能更新后返回 `database=ready`、`schemaVersion=10`、`build=0.10-enterprise-2`。
5. 取得授权后，在测试入口使用真实 A1 员工验证登录、刷新、退出及角色分流；用非 A1 或未授权账号验证拒绝。用两个设备各登录一个角色，完成导入、评分、分配面试和反馈。 [培训宝接入指南](https://www.workbuddy.link/p/xTbM0sc3kZzcluJmeOuI46?source=2)

下面是同机 Nginx 的核心代理参数，供运维评审。域名、证书、监听、日志位置和服务账号按获批的环境填写，先核对目标 Nginx 的配置与实际限制。HTTPS 回调测试使用实际 TLS 和本机 Node 反向代理。

```nginx
# 在 http 块定义，使用 URI 路径以排除 OAuth 回调查询参数
log_format recruitment_path '$time_iso8601 $request_method $uri $status $request_time';

# 在实际 HTTPS server 块内
client_max_body_size 70m;
access_log /var/log/nginx/recruitment-access.log recruitment_path;
location / {
    proxy_pass http://127.0.0.1:8766;
    proxy_set_header Host $http_host;
    proxy_set_header Forwarded "";
    proxy_set_header X-Forwarded-Host "";
    proxy_set_header X-Forwarded-Proto "";
    proxy_read_timeout 380s;
}
```

上传解析与历史同步接口的超时需一起核对。控制代理访问日志、错误日志及请求体临时目录的访问权限。 [Nginx HTTP Core](https://nginx.org/en/docs/http/ngx_http_core_module.html#client_max_body_size) · [Nginx Proxy](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header)

## 备份与恢复

- 停止指定实例的写入和评分后，使用该实例的 `RECRUITMENT_DATA_DIR` 运行命令。备份目录与恢复目录的父目录需存在，目标目录必须全新。使用仅服务或备份账号可访问的位置。数据文件和模型配置均可能含敏感资料。

```text
node src/storage-backup.js backup <新备份目录>
node src/storage-backup.js restore <备份目录> <新数据目录>
```

- 备份从 SQLite 一致性快照中收集附件引用，核对 SHA-256、数据库完整性和外键，并在最后写入清单。包含该实例数据库、引用的原件和现有 model.env。培训宝应用密钥、TLS 私钥和外部服务配置由原密钥管理端恢复。
- 恢复先验数据库、清单和文件的匹配，再写入新目录。会话会被撤销，旧的待执行评分需重新确认。用隔离配置启动恢复实例，核对健康检查、岗位/应聘、面试反馈和原件下载，再决定是否切换数据目录。演练结束保留原数据目录。
- 升级前保留一份与旧版代码配套的备份。若回退代码，使用旧版可读的备份恢复到新目录，核对备份后的业务增量，再切换服务。不直接用旧代码打开较新的 schema。

# Pwiki DSH 插件架构与 DSH SDK 调研记录

## 1. 当前目标

Pwiki DSH 应作为独立第三方 DSH 插件运行，不复制到 `deepseek-harness/packages/`，不移动 Pwiki 源码，也不修改 DSH 主仓库来适配 Pwiki。

真实插件源码目录：

```text
/mnt/data/demo/pi-agent-extensions/Pwiki/pwiki-dsh
```

工作区入口：

```text
/mnt/data/demo/dsh插件/pwiki-dsh
```

后者是指向真实源码目录的软链接。

## 2. DSH SDK 与 Web 插件通信的区分

### `@deepseek-ai/dsh-sdk-client`

DSH SDK 位于：

```text
/mnt/data/demo/deepseek-harness/packages/sdk/client
/mnt/data/demo/deepseek-harness/packages/sdk/server
```

它提供外部进程通过 stdio JSON-RPC 驱动 DSH 的能力，不是浏览器 Client 插件访问 Host 的 API。因此 Pwiki 浏览器端不应依赖 `dsh-sdk-client` 来实现文件浏览。

### Web Client 的正式通信入口

DSH Web Client 连接服务位于：

```text
/mnt/data/demo/deepseek-harness/packages/client/connection/src/client/index.ts
```

Client 插件可以使用：

```ts
ctx.connection.api
ctx.connection.rpc
```

其中 `ctx.connection.rpc` 是通用逻辑 RPC 通道，适合普通第三方插件实现：

```text
Client → connection.rpc → Host
```

这比使用 `globalThis.harness`、`host.call` 或 Dynamic Cordis 专用接口更符合静态独立插件契约。

## 3. `ctx.remote.pwiki` 的适用范围

`ctx.remote.pwiki` 属于 DSH Typert Remote 体系，并不是普通插件自动拥有的服务。完整 Remote 方案需要：

- Host Service 的 Remote 描述；
- Typert 生成的 Host / Client descriptors；
- Client Remote contribution mount；
- Host Gateway、Client Connection、Typert Registry 等组合；
- package exports 指向真实生成 artifacts。

当前 Pwiki package 曾声明：

```json
"./remote": "./lib/typert.remote-client.js",
"./typert": "./lib/typert.host.js"
```

但这些文件并不存在。因此在采用普通独立插件模式时，应删除这些 exports，并移除对 Typert generator 的依赖。

## 4. 推荐的普通插件架构

### Host 半部

Pwiki Host 继续提供：

- Pwiki Service；
- `pwiki_*` Model Tools；
- 普通 Cordis Host plugin；
- 用于 Client 文件浏览的 Host RPC handler。

建议的业务端点包括：

```text
/pwiki/sources
/pwiki/status
/pwiki/files
/pwiki/entry
/pwiki/search
```

端点的具体 channel 与 endpoint 字符串必须以 DSH `ClientConnectionRpc` 和 Host RPC 注册契约为准，不应凭空猜测。

### Client 半部

Pwiki Client 注入并使用 DSH 的连接服务：

```json
{
  "dsh": {
    "client": {
      "inject": [
        "@deepseek-ai/dsh-client-runtime",
        "@deepseek-ai/dsh-client-ui-slots",
        "@deepseek-ai/dsh-client-connection"
      ],
      "platform": "web"
    }
  }
}
```

Client 文件浏览器通过 `ctx.connection.rpc` 调用 Host，不使用：

```ts
ctx.remote.pwiki
globalThis.harness
host.call
```

## 5. 独立插件构建契约

构建完成后必须存在：

```text
lib/index.js
lib/client.js
lib/types/**/*.d.ts
```

`package.json` 至少应提供普通入口和 Client 入口：

```json
{
  "main": "./lib/index.js",
  "types": "./lib/types/index.d.ts",
  "exports": {
    ".": {
      "types": "./lib/types/index.d.ts",
      "import": "./lib/index.js",
      "default": "./lib/index.js"
    },
    "./client": {
      "types": "./lib/types/client/index.d.ts",
      "import": "./lib/client.js",
      "default": "./lib/client.js"
    },
    "./package.json": "./package.json"
  }
}
```

不得保留指向不存在文件的：

```text
./remote
./typert
```

Client bundle 必须符合 DSH Web 的 `__ModuleLoader__` 加载格式，并且不能把 Pwiki Core、Node-only 模块或 Host Service 打进浏览器 bundle。

## 6. 推荐验证顺序

先在 Pwiki 插件自己的物理目录执行：

```bash
cd /mnt/data/demo/pi-agent-extensions/Pwiki/pwiki-dsh
pnpm install
pnpm run build
```

然后检查：

```bash
test -f lib/index.js
test -f lib/client.js
test -f lib/types/index.d.ts
```

确认构建契约一致后，再安装到 DSH profile：

```bash
cd /mnt/data/demo/deepseek-harness
DSH_HOME=/home/li/.dsh pnpm dsh plugin --profile web add \
  link:/mnt/data/demo/pi-agent-extensions/Pwiki/pwiki-dsh
```

最后启动 Web 并分别验证：

1. Host bundle 是否加载；
2. `dsh.bundle.patch` 是否生效；
3. `pwiki_*` tools 是否可调用；
4. Client overlay 是否显示；
5. 文件列表、Entry、搜索 RPC 是否返回真实 Pwiki 数据。

## 7. 当前结论

普通插件模式是当前最稳妥的路径：

```text
普通 Host plugin
+ 普通 Client bundle
+ dsh.bundle.patch
+ ctx.connection.rpc
```

暂不继续使用 Typert Remote artifacts，也不复制 Pwiki 到 DSH workspace。下一步应先查清 Host 侧普通 RPC handler 的注册 API，再改造 Pwiki Client 与 Host 的文件浏览通信。

# dsh-plugins 插件合集

一堆写给 **DeepSeek Harness（DSH）** 的小插件。多数是实验性的：把某种机制做成可观测、可调参的东西，装上之后能在会话里直接看到它起作用。

每个插件都是独立的 bundle，放在 `packages/` 下，装哪个选哪个目录即可，不需要整仓。

## 插件

| 插件 | 一句话 | 状态 |
|---|---|---|
| [`emotion-sim`](packages/emotion-sim) | 情感模拟：事件 → 评价 → 状态 → 表现/动作，0–100 强度、全局与按对象状态、时间衰减，蓝色女仆鲸鱼娘角色与五种性格，每轮结尾显示当前情感 | 可用 |
| [`code-notes`](packages/code-notes) | 编程学习笔记：写完代码自动整理函数清单，按类型标记、按相似度查重合并、每个函数一句话（npm：`dsh-learning-notes`） | 可用 |
| [`memory-doc`](packages/memory-doc) | 长期记忆：工作与日常闲聊都整理成带时间戳、来源会话的文档，每个会话最多 100 条，新会话按需读取；可选逻辑链路记忆，自动脱敏记录「怎么做」用于溯源 | 可用 |

## 安装

### 方式一：按包名装（已发布到 npm 的插件）

侧栏 → **插件** → **添加插件**，直接填包名：

```
dsh-emotion-sim      # 情感模拟
dsh-learning-notes   # 编程学习笔记
dsh-memory-doc       # 长期记忆文档
```

可以带版本：`dsh-emotion-sim@0.11.1`。安装完成后**刷新页面**。

DSH 的安装器底层是 pnpm，所以只要包在 npm 上能被解析，就能按名字装。插件更新后，在插件页对它执行一次「更新」（或卸载重装）。

### 方式二：从本地目录装（开发中、未发布的插件）

1. 把仓库克隆到本地任意位置
2. 侧栏 → **插件** → **添加插件**
3. 填插件的绝对路径，例如：

```
C:\path\to\dsh-plugins\packages\emotion-sim
```

4. 安装完成后**刷新页面**（新插件的浏览器半身需要重新加载）

命令行方式（需要允许审批的会话）：

```
plugin_manager action=install_bundle target=<上面那个路径>
```

### 给新插件起名

要让插件能按名字装，包名要符合 npm 规则，并且**先发布**：

```bash
cd packages/<插件目录>
npm login          # 首次需要
npm publish        # 无 scope 会占用全局名字，发布前先确认可用
```

建议统一用 `dsh-` 前缀，这样在安装框里一眼就能认出哪些是 DSH 插件。

## 目录约定

```
dsh-/
├── packages/
│   └── emotion-sim/
│       ├── package.json        必须声明 dsh.bundle.patch
│       ├── cordis.patch.yml    把插件插入 profile 的 cordis 根
│       ├── index.js            Host 半身
│       ├── client.js           浏览器半身（可选）
│       ├── locale/             插件列表里显示的名字与描述
│       └── icon.svg
├── LICENSE
└── README.md
```

## 注意

- 这些插件都改 profile 级别的状态（`~/.dsh/...`），装上之后**所有会话**都受影响。
- 以本地目录安装时，Node 解析不到 DSH 安装目录里的包，所以插件里**不要裸导入** `@deepseek-ai/*`；需要 `defineTool` 之类的工具函数时，自己内联一份等价实现。
- 浏览器半身的模块 id 必须**等于 package.json 的 name**，否则加载不上。

## License

MIT

# dsh- 插件合集

一堆写给 [DeepSeek Harness](https://github.com/deepseek-harness)（DSH）的小插件。多数是实验性的：把某种机制做成可观测、可调参的东西，装上之后能在会话里直接看到它起作用。

每个插件都是独立的 bundle，放在 `packages/` 下，装哪个选哪个目录即可，不需要整仓。

## 插件

| 插件 | 一句话 | 状态 |
|---|---|---|
| [`emotion-sim`](packages/emotion-sim) | 情感模拟：把情感做成可计算的状态与联动 | 可用 |

## 安装

DSH 的插件页支持从**本地绝对路径**安装 bundle。流程：

1. 把仓库克隆到本地任意位置
2. 侧栏 → **插件** → **添加插件**
3. 填插件的绝对路径，例如：

```
C:\path\to\dsh-\packages\emotion-sim
```

4. 安装完成后**刷新页面**（新插件的浏览器半身需要重新加载）

命令行方式（需要允许审批的会话）：

```
plugin_manager action=install_bundle target=<上面那个路径>
```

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

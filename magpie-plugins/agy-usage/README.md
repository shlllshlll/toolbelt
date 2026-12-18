# magpie-agy-quota

一个面向 [Magpie](https://usemagpie.ai) 的**只读、纯手动** Antigravity 额度查看插件。

## 设计原则

- **零反代能力**：不提供 `auth.loader`，`config.provider["agy-usage"].models` 为空对象 `{}`，Magpie 不会向本插件路由任何模型请求。
- **不响应定时轮询**：即使 Magpie 后台定时任务或打开额度页触发 `auth.usage()`，本插件也**绝不执行 `agy` 命令或发起任何网络请求**，仅读取本地缓存的上次快照。
- **仅在手动点击按钮时查询**：利用 Magpie 的卡片动作机制（`auth.action`），只有你在额度卡片上**手动点击「刷新用量」按钮**时，才执行一次本地 `agy usage --json`，将结果写入缓存并立即刷新卡片显示。

> 注意：卡片右上角 Magpie 自带的刷新图标会调用 `auth.usage()`，本插件同样将其视为只读（直接返回本地缓存），不会触发 `agy` 调用；只有点击卡片上的 **「刷新用量」** 动作按钮才会真正调用 `agy usage --json`。

## 前置要求

1. 本机已安装并登录 Antigravity CLI（`agy`），且支持 `agy usage --json`。
2. 已安装 Magpie。

## 安装与使用

### 1. 安装插件

推荐使用 Magpie CLI 直接从 npm 安装：

```bash
magpie plugin add magpie-agy-quota
```

也可以在 Magpie 界面中进入 **Plugins（插件）** 添加 `magpie-agy-quota`，或指向本地目录开发调试：

```bash
magpie plugin add /path/to/toolbelt/magpie-plugins/agy-usage
```

### 2. 绑定本地 `agy`

在 Magpie 的 **Providers（供应商）** 中找到 **Antigravity Usage**，点击登录/绑定即可（一键完成，不要求粘贴任何密钥，也不会触发网络请求）。

### 3. 手动刷新用量

打开 Magpie 的 **Usage（额度）** 页面，找到 **Antigravity Usage** 卡片，点击卡片上的 **「刷新用量」**（`Refresh usage`）按钮即可调用一次 `agy usage --json` 并更新进度条与重置时间。

## 可选配置

- `AGY_BIN`：如果 `agy` 不在默认 `PATH` 或常见路径（`~/.local/bin/agy`、`/opt/homebrew/bin/agy`、`/usr/local/bin/agy`、`~/.antigravity/bin/agy`）中，可通过环境变量 `AGY_BIN` 指定可执行文件路径。
- 缓存路径：默认保存在 `$XDG_CACHE_HOME/magpie-agy-usage/cache.json`（未设置时为 `~/.cache/magpie-agy-usage/cache.json`），重启 Magpie 后仍会展示上次手动查询的结果而不会自动联网。

## 测试

```bash
npm test
```

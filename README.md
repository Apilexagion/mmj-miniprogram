# 美美佳小程序（mmj-miniprogram）

私有 monorepo，包含美美佳小程序项目的三个组成部分。各子目录通过 `git subtree` 引入，保留各自完整的提交历史。

| 子目录 | 说明 | 原仓库分支 |
| --- | --- | --- |
| `api/` | 后端服务（Node.js / Express） | `mmj_mp_api` @ `main` |
| `admin-web/` | 管理后台（Vue 3 / Vite） | `admin-web` @ `main` |
| `miniprogram/` | 客户微信小程序 | `miniprogram` @ `dev-next` |

## 子目录更新

```bash
# 从原仓库拉取某个子目录的最新改动
git subtree pull --prefix=api <原仓库路径> main
git subtree pull --prefix=admin-web <原仓库路径> main
git subtree pull --prefix=miniprogram <原仓库路径> dev-next
```

## 本地开发

各子目录可独立进入安装依赖与运行，详见各自目录下的说明文件。

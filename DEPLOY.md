# 部署到公网（GitHub Pages）

本项目是**纯静态站点**，不需要构建、不需要服务器，GitHub Pages 免费额度足够。

## 0. 部署前必读：数据不会跟着过去

`localStorage` 按「协议 + 域名 + 端口」隔离。本地地址（如 `http://localhost:8080`）换成 `https://用户名.github.io/仓库名/` 后，原来的角色 / 对话 / 设置 / token 统计不会自动同步：

1. 先在旧地址的 **设置 → 本地数据** 点「导出全量备份」，保存 JSON 文件（是否包含 API Key 可在弹窗中选择，推荐脱敏导出）。
2. 打开公网新地址 → 进入 **设置 → 本地数据** 点「导入备份」，选中刚才的 JSON 文件覆盖导入即可。

> 别把包含真实 API Key 的备份发给别人或传到公开仓库。

## 1. 在 GitHub 网页上建仓库

1. 打开 https://github.com/new
2. Repository name 填 `tavo-web`（或任意名字，下面命令要一致）
3. 选 **Public**（免费版只能从公开仓库发布 Pages；Private 需要付费）
4. **不要**勾选 Add a README / .gitignore / license，保持空仓库
5. 点 Create repository

## 2. 在本机执行 Git 命令

当前工作区已初始化 Git 仓库；如需推送到你自己的新建远端仓库，可打开 Git Bash 进入项目目录后检查或更新 `origin`：

```bash
cd /e/game/job/2026-11-16-21-50-41/tavo-web

git status
git add index.html manifest.json icon-180.png icon-192.png icon-512.png package.json css js docs README.md DEPLOY.md .nojekyll .gitignore .github
git commit -m "deploy tavo-web to GitHub Pages"

git branch -M main
git remote set-url origin https://github.com/你的用户名/tavo-web.git   # 首次无 remote 时改用 git remote add origin ...
git push -u origin main
```

- `.gitignore` 已写好，会排除 `node_modules/`、`screenshots/`、`e2e-*.mjs`
- 如果想用 HTTPS 方式推送但没配置凭据，GitHub 需要使用 **Personal Access Token** 代替密码；也可以配置 SSH key 后使用 `git@github.com:你的用户名/tavo-web.git`

## 3. 开启 GitHub Pages

进仓库网页 → **Settings** → 左侧 **Pages** → Build and deployment：

- **推荐（GitHub Actions）**：Source 选 `GitHub Actions`，项目已带 `.github/workflows/deploy.yml`，推送到 `main` 即自动部署
- 或选 `Deploy from a branch`，Branch 选 `main`、目录选 `/ (root)`，Save

等待 1–2 分钟，打开：

```
https://你的用户名.github.io/tavo-web/
```

## 4. 以后更新

改完代码后：

```bash
git add index.html manifest.json icon-180.png icon-192.png icon-512.png package.json css js docs README.md DEPLOY.md .nojekyll .github
git commit -m "update"
git push
```

## 5. 安全提醒

- 网站是公开的，任何人拿到地址都能打开；但**数据只存在各自浏览器**，不共享
- API Key 只存在浏览器 `localStorage`，不会写进代码；**不要把真实 Key 提交到仓库**
- 如果之前误传了含 Key 的备份 JSON，立刻去 GitHub 删掉该文件并重置 Key

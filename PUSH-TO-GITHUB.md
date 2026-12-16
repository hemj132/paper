# 推送到 GitHub 说明

本仓库已配置远程：`https://github.com/hemj132/paper.git`

## 网络环境注意（重要）

本机全局 `~/.gitconfig` 配置了企业内网 Git 的 SSL 证书（zdkj），会导致访问 GitHub 报 SSL 错误。
推送时必须绕过全局配置。已在本目录提供空配置文件 `.git-empty-config`，推送时这样执行：

```bash
GIT_CONFIG_GLOBAL=.git-empty-config GIT_CONFIG_SYSTEM=.git-empty-config \
  git -c http.version=HTTP/1.1 push -u origin main
```

## 认证（需要 Personal Access Token）

GitHub 已不再接受账号密码推送，需要用个人访问令牌（PAT）：
1. GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic)
2. Generate new token，勾选 `repo` 权限
3. 推送时用户名填 GitHub 用户名 `hemj132`，密码处粘贴该 token

# 推送到 GitHub 说明

- 远程仓库：`https://github.com/hemj132/paper`（已推送，分支 `main`）
- 当前环境：**git 协议被本机代理阻断**（`github.com:443` 的 CONNECT 返回 502），但 `api.github.com` 可用。

## 首次推送已完成

代码已通过 GitHub API（`push_via_api.py`）上传，历史压缩为单个初始提交。
本地仓库 `paper/` 仍保留完整提交历史（含各子仓库历史、`fix(upload)` 提交）。

## 以后如何推送（二选一）

### 方式 A：代理恢复后，走正常 git push

本机全局 `~/.gitconfig` 配了企业内网 Git 证书（zdkj），会干扰 GitHub。仓库级凭据已单独配好（不影响其他项目），推送时用空配置绕开企业证书：

```bash
cd paper
GIT_CONFIG_GLOBAL=.git-empty-config GIT_CONFIG_SYSTEM=.git-empty-config \
  git -c http.version=HTTP/1.1 push -u origin main
```

凭据存在 `C:\Users\hemj\.git-credentials-paper-github`（仅本机、仓库级读取，全局未改动）。
前提：代理能连通 `github.com:443`（当前不通，需调整代理软件的分流规则或换节点）。

### 方式 B：代理不通时，继续用 API 推送

在 `服务器/` 目录执行：

```bash
python push_via_api.py
```

脚本读取凭据文件里的 token，把本地跟踪文件镜像到远程（会新建提交）。注意：API 方式不保留逐次提交历史，适合网络受限时的应急同步。

## 令牌说明

- PAT（classic，含 `repo` 权限）已记录在 `C:\Users\hemj\.git-credentials-paper-github`。
- 该凭据只在 `paper` 仓库的本地配置里启用，其他项目（含企业内网 GitLab）不受影响。
- 令牌到期后更新该文件即可；README 与令牌相关操作可参考 `api.github.com/user` 验证有效性。

# 酷酷 · 智能客服 Docker 部署指南

## 一、本地打包

# 构建镜像
docker build -t kuku-bot .

# 本地测试（记得带上 API Key）
docker run -p 3456:3456 -e OPENAI_API_KEY=你的Key -e OPENAI_BASE_URL=https://oneapi.qunhequnhe.com/v1 kuku-bot


## 二、推荐部署平台（按简单程度排序）

### 🥇 Railway（最省心）
# 1. 把整个项目文件夹推到 GitHub
# 2. 在 railway.app 新建项目 → Deploy from GitHub repo
# 3. 设置环境变量：
#    OPENAI_API_KEY=sk-xxx
#    OPENAI_BASE_URL=https://oneapi.qunhequnhe.com/v1
# 4. 自动部署，给你一个 xxx.railway.app 域名

### 🥈 Fly.io
# 安装 flyctl 后：
fly launch
fly secrets set OPENAI_API_KEY=sk-xxx
fly secrets set OPENAI_BASE_URL=https://oneapi.qunhequnhe.com/v1
fly deploy

### 🥉 Zeabur（国内友好）
# 1. GitHub 推送代码
# 2. zeabur.com 导入仓库
# 3. 自动检测 Dockerfile，设置环境变量即可

### 🏅 阿里云 / 腾讯云轻量服务器
# 如果已有服务器，直接 scp 上传后：
docker run -d --restart=always -p 3456:3456 \
  -e OPENAI_API_KEY=sk-xxx \
  -e OPENAI_BASE_URL=https://oneapi.qunhequnhe.com/v1 \
  -v $(pwd)/knowledge-base.json:/app/knowledge-base.json \
  kuku-bot


## 三、注意事项

1. 知识库持久化：用 `-v` 挂载 knowledge-base.json，否则容器重启数据丢失
2. API Key 用环境变量传入，不要写死在代码里
3. 建议加个 Nginx 反代 + HTTPS
4. 如果面向国内用户，选国内服务器延迟更低

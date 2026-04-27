# Amazon ASIN Media Tool

输入 ASIN 和 Amazon 站点，抓取商品页的橱窗图、A+ 图和视频素材。

当前项目有两种使用方式：

- CLI：适合批量、自动化、后续给 skill 调用
- 本地页面：适合日常使用、预览结果、继续迭代功能

## 启动页面

```bash
npm run start
```

打开：

```text
http://localhost:3000
```

页面可以输入：

- ASIN
- 站点，例如 `us`
- 视频清晰度：`480 / 720 / 1080 / highest`

抓取结果默认输出到：

```text
downloads/<site>/<asin>/
```

目录里会包含：

- `metadata.json`：抓取结果、页面 URL、图片 URL、视频 URL、下载文件名
- `gallery/gallery-*`：橱窗图。脚本会按图片 ID 去重，并优先下载高分辨率图
- `aplus/aplus-*`：A+ 页面内容图
- `videos/video-*`：商品页视频。Amazon 通常提供 HLS 流，脚本会选择指定清晰度并合并为 `.ts` 文件

## CLI 使用

```bash
npm run scrape -- B0EXAMPLE us
```

或者：

```bash
node src/amazon-image-scraper.js --asin B0EXAMPLE --site us
```

常用站点：

```text
us, uk, de, fr, it, es, ca, mx, jp, au, nl, se, pl, sg
```

参数示例：

```bash
node src/amazon-image-scraper.js B0EXAMPLE us --video-quality 720
node src/amazon-image-scraper.js B0EXAMPLE us --no-download
node src/amazon-image-scraper.js --help
```

## GitHub 版本管理

建议把代码上传到 GitHub，但不要上传下载下来的图片和视频。

项目已经包含 `.gitignore`，会忽略：

```text
downloads/
downloads-*/
node_modules/
.env
```

第一次上传 GitHub 的大致步骤：

```bash
git add .
git commit -m "Initial Amazon ASIN media tool"
git branch -M main
git remote add origin <你的 GitHub 仓库地址>
git push -u origin main
```

注意：当前本机 Git 可能会提示 `safe.directory`，需要先按 Git 提示把当前目录加入安全目录。

## 说明

这个工具解析公开商品页 HTML。Amazon 可能因为地区、频率、验证码或页面结构变化返回不可解析内容；如果后续遇到这种情况，可以继续增加浏览器模式或接入合规的数据服务。

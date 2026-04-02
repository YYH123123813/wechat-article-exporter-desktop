# 微信公众号文章导出工具

一个用于批量下载微信公众号文章的桌面应用程序，支持保存文章的文字、图片和媒体内容，方便离线学习。

## 功能特性

- ✅ 批量导出公众号文章
- ✅ 完整保存文章内容（文字、图片）
- ✅ 本地化存储，支持离线阅读
- ✅ 现代化美观的用户界面
- ✅ 实时显示导出进度
- ✅ 自动下载文章中的图片

## 技术栈

- **Electron** - 跨平台桌面应用框架
- **React** + **TypeScript** - 现代化前端框架
- **Ant Design** - 企业级UI设计语言
- **Puppeteer** - 自动化浏览器工具
- **Node.js** - 后端运行环境

## 开发指南

### 安装依赖

```bash
npm install
```

### 开发模式

启动开发服务器（需要两个终端）:

终端 1 - 启动 webpack dev server:
```bash
npm run dev
```

终端 2 - 启动 Electron:
```bash
NODE_ENV=development npm start
```

### 构建应用

构建生产版本:
```bash
npm run build
```

### 打包应用

打包成可分发的应用程序:
```bash
npm run dist
```

这将在 `release` 目录下生成可安装的应用程序:
- macOS: `.dmg` 和 `.zip` 文件
- Windows: `.exe` 和 portable 版本
- Linux: `.AppImage` 和 `.deb` 文件

## 使用说明

1. 启动应用程序
2. 点击"开始使用"按钮
3. 输入任意一篇公众号文章的链接（例如: https://mp.weixin.qq.com/s/xxxxx）
4. 点击"开始导出"
5. 等待下载完成
6. 查看导出的文章（默认保存在 `downloads` 目录）

## 文件结构

导出的文章按以下结构组织:

```
downloads/
  [公众号名称]/
    articles/
      [文章ID]/
        index.html      # 文章HTML文件
        images/         # 文章图片文件夹
          cover.jpg     # 封面图片
          image_0.jpg   # 文章中的图片
          image_1.jpg
          ...
        metadata.json   # 文章元数据
```

## 注意事项

- 请遵守微信公众平台的相关规定
- 导出的文章仅供个人学习使用
- 请勿用于商业用途或侵犯版权
- 建议设置合理的导出间隔，避免对服务器造成过大压力

## 许可证

ISC License

## 贡献

欢迎提交 Issue 和 Pull Request！

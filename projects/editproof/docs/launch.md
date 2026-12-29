# Windows 一键启动

解压到可写目录，双击项目根目录的 **Start-EditProof.cmd**。工作台默认在浏览器中打开 [本机页面](http://127.0.0.1:4178/)。使用时保留启动窗口，结束时可在工作台关闭服务，或在窗口中按 Ctrl+C。

- 已有可用的 `.venv` 和运行依赖时，启动器直接使用它们。
- 首次使用需安装 Windows 64 位 Python 3.13，并提供 `py -3.13` 或 `python` 命令。启动器会在项目目录建立独立虚拟环境，从 `requirements.txt` 安装缺少的依赖。首次安装通常需要联网。安装中断后可重新双击。
- 重复启动会先核对本机 4178 端口的页面。与本版本的工作台模板匹配时直接复用。其他服务、无法识别的页面或超时会触发提示，启动器不会关闭占用端口的程序。

## 草稿目录

未配置目录时，草稿列表保持关闭。要启用它，可任选以下一种方式设置包含多个草稿文件夹的**父目录**。

1. 设置环境变量 `EDITPROOF_DRAFT_ROOT`，例如 `D:\Video\Drafts`。
2. 在项目下的 `.runs\draft-root.txt` 中保存一行路径，使用 UTF-8 编码。相对路径以项目目录为准。

非空环境变量优先。指定路径无效时关闭草稿列表，其他功能仍可使用。重启服务使改动生效。该文件可能包含本机个人目录信息，请勿随程序分发。

## 命令行和开发环境

已有依赖时，在项目目录运行以下命令可启动服务并保留浏览器关闭状态。

```powershell
.\.venv\Scripts\python.exe -m editproof.launch
```

需要运行测试时，可另行安装 `requirements-dev.txt`。启动器不会自动安装开发工具。

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest -q tests/test_launch.py
```

启动器测试使用模拟连接、安装和浏览器操作。测试不会启动剪映、打开真实浏览器或读取本机草稿。

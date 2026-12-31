<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="Skein logo" />
</p>

<h1 align="center">Skein</h1>

> [!IMPORTANT]
> **This is an unofficial fork.** Skein is based on the [T3 Code source code](https://github.com/pingdotgg/t3code). It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. For the official app, downloads and support, go to [t3.codes](https://t3.codes).

Skein is a personal web interface for running several coding agents on several machines. It changes only the web interface. The server, desktop and mobile code comes from upstream unchanged, apart from logos and icons.

这是一个非官方的个人改版，基于 T3 Code 的开源代码，只改了网页界面，与 T3 Tools, Inc. 无关。

## What is different

- **Limits card:** the thread details card shows the limits of every agent, not only the one the thread uses.
- **Limits page:** Usage > Limits shows one card per agent and names the machine each account is on.
- **Sidebar:** threads that need you are listed first. Below them, project folders name their machine, and "No project" comes last. This builds on Settings > Labs > "Boring sidebar (group by project)", so turn that on.

## Use it

There are no prebuilt downloads. You need the official desktop app in the same version that this branch is based on, and Vite+ set up as in the [development guide](./docs/operations/00_development.md).

```bash
vp i
cd apps/web
vp build
```

In the desktop app, choose View > Use Custom Frontend… and pick `apps/web/dist`. [Custom frontends](./docs/user/custom-frontends.md) has the details.

## Update to a new upstream release

1. Rebase the default branch onto the new release tag of the [upstream repository](https://github.com/pingdotgg/t3code).
2. Run `python3 fork/rebrand.py` to replace any T3 logos that the release brought back. It needs Pillow.
3. Build again.

## About the remaining T3 Code mentions

Interface messages, code identifiers and the documents in `docs/` still say "T3 Code" where upstream wrote it. They describe the upstream software that this interface connects to, and do not mean that this project is official.

Please don't report problems with this fork to the T3 Code maintainers.

## License

The source code is under the [MIT License](./LICENSE), copyright T3 Tools Inc. T3 Code and T3 are trademarks of T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md) for their policy.

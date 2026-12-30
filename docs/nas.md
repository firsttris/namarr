---
title: namarr on a NAS (Synology, Unraid, TrueNAS)
description: >-
  Install namarr on a Synology, Unraid or TrueNAS from a template, in the browser: which file to paste,
  the folder and the user to check, and where to find the setup code.
---

# namarr on a NAS

Install namarr from a ready-made template, in the browser: [Synology](#synology) · [Unraid](#unraid) ·
[TrueNAS](#truenas).

Then open `http://<address of your NAS>:8420` and create your account with the [setup code](#the-setup-code). Add your
folders under **Settings → Folders** ([Folders and libraries](installation.md#folders-and-libraries)): in the templates
everything is below `/data`.

> [!NOTE]
> The templates mount **one folder for downloads and library** (say `data/downloads` and `data/media`): within one mount
> a move is instant, across two namarr has to copy.

## The setup code

namarr writes it into its log, so nobody else in your network can create the account before you.

| System | Where the log is |
|---|---|
| Synology | **Container Manager › Container › `namarr` › Details › Log** |
| Unraid | **Docker**, click the `namarr` icon, **Logs** |
| TrueNAS | **Apps › namarr**, under **Workloads** the icon **View Logs** |
| Portainer | **Containers › `namarr` › Logs** |

Look for this line:

```text
namarr setup code:  K7QM-2XRD-94TB
```

- **Several codes?** Only the newest counts: every start makes a new one.
- **No code?** The account exists already, `NAMARR_TOKEN` is set (the setup asks for that instead), or the log is cut
  off: restart the container and look again.
- **"Too many failed attempts"?** After 10 wrong codes, wait a minute.

## Synology

Needs DSM 7.2 or newer with the package **Container Manager**.

1. **File Station:** create the folder `namarr` in the shared folder `docker`.
2. **Container Manager › Project › Create:** project name `namarr`, path `/docker/namarr`, source **Create
   docker-compose.yml**.
3. Paste
   [`docker/synology/compose.yml`](https://raw.githubusercontent.com/firsttris/namarr/main/docker/synology/compose.yml)
   and check the lines under `<-`:
    - `/volume1/data`: the shared folder with downloads and library. It must exist; DSM does not create it.
    - `PUID`: the DSM user namarr writes as, with write access to that folder (`id <name>` over SSH; `1026` is usually
      the first user).
4. Skip the web portal settings and finish. The first start downloads the image, which takes a few minutes.
5. Create your account with the [setup code](#the-setup-code) at `http://<address of your NAS>:8420`.

**Update:** **Container Manager › Image**, update `namarr`; or stop the project and build it again.

## Unraid

namarr is not in the Community Applications yet. Fetch the template in Unraid's **terminal** (icon at the top right):

```bash
wget -O /boot/config/plugins/dockerMan/templates-user/my-namarr.xml https://raw.githubusercontent.com/firsttris/namarr/main/docker/unraid/namarr.xml
```

1. **Docker › Add Container**, choose `namarr` under **Template**.
2. Check the folder with your downloads and your library, then **Apply**.
3. Get the [setup code](#the-setup-code), then click the `namarr` icon and **WebUI**.

namarr runs as `nobody:users` (99:100) with `UMASK` 002, so the group `users` can move and delete renamed files over
the network.

**Update:** **Docker › Check for Updates**, then **apply update**.

## TrueNAS

Needs TrueNAS SCALE 24.10 or newer; older versions run apps with Kubernetes.

1. **Datasets:** note the path of the dataset with downloads and library, e.g. `/mnt/tank/data`, and give the user
   `apps` (568) write access (**Edit** under *Permissions*).
2. **Apps › Discover Apps**, the menu **⋮** next to **Custom App**, **Install via YAML**. Name: `namarr`.
3. Paste
   [`docker/truenas/compose.yml`](https://raw.githubusercontent.com/firsttris/namarr/main/docker/truenas/compose.yml),
   put your path into the line under `<-` and save.
4. Create your account with the [setup code](#the-setup-code) at `http://<address of your NAS>:8420`.

The database is in the volume `config` on the pool of your apps. Datasets with NFSv4 ACLs may refuse to set timestamps
on a copy; it then keeps the time of copying.

**Update:** **Apps › namarr**, pull the images again and restart the app.

## Good to know

- **Port 8420 is taken:** change the left number in `"8420:8420"` (Unraid: **WebUI**) and use it in the browser.
- **`EACCES: permission denied`:** the `PUID`/`PGID` user may not write there. Give it access, or enter the user the
  files belong to.
- **Download client on the same NAS** with other paths: `NAMARR_PATH_MAP` translates them, see
  [Download client hook](automation.md#download-client-hook).
- **Backup:** [Updates and backup](installation.md#updates-and-backup).

> [!WARNING]
> From the internet, use a reverse proxy with HTTPS or a VPN. Do not forward port 8420 in your router.

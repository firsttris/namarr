---
title: namarr on a NAS (Synology, Unraid, TrueNAS)
description: >-
  Install namarr on a Synology, Unraid or TrueNAS from a template, in the browser: which file to paste,
  the folder and the user to check, and where to find the setup code.
---

# namarr on a NAS

For each system there is a template with the published image. There is no token to make beforehand.

- [Synology](#synology) (Container Manager)
- [Unraid](#unraid)
- [TrueNAS](#truenas)
- [The setup code](#the-setup-code): where it is, also in Portainer

After the installation, open `http://<address of your NAS>:8420`. namarr asks for the **setup code**, a user
name and a password. Then add your folders under **Settings → Folders**
([Folders and libraries](installation.md#folders-and-libraries)): in the templates everything is below `/data`.

**One folder for downloads and library.** The templates mount one folder that holds both, for example
`data/downloads` and `data/media`. Within one mount a move is instant; across two mounts namarr has to copy.

## The setup code

namarr writes the code into its log. It proves that you own the server: nobody else in your network can
create the account before you.

| System | Where the log is |
|---|---|
| Synology | **Container Manager › Container › `namarr` › Details › Log** |
| Unraid | **Docker**, click the `namarr` icon, **Logs** |
| TrueNAS | **Apps › namarr**, under **Workloads** the icon **View Logs** |
| Portainer | **Containers › `namarr` › Logs** |

Look for the frame:

```text
============================================================

   namarr setup code:  K7QM-2XRD-94TB
   Einrichtungscode:   K7QM-2XRD-94TB

   Type it into the setup page in your browser.
   New at every start until there is an account.

============================================================
```

- **Several codes in the log?** Every start makes a new one. Only the newest counts.
- **No code in the log?** Then the account exists already, `NAMARR_TOKEN` is set (the setup asks for that
  instead), or the log is cut off: restart the container and look again.
- **"Too many attempts"?** After 10 wrong codes namarr waits a minute.

## Synology

Needs DSM 7.2 or newer with the package **Container Manager**.

1. **File Station:** create the folder `namarr` in the shared folder `docker`.
2. **Container Manager › Project › Create:** project name `namarr`, path `/docker/namarr`, source **Create
   docker-compose.yml**.
3. Paste the content of
   [`docker/synology/compose.yml`](https://raw.githubusercontent.com/firsttris/namarr/main/docker/synology/compose.yml)
   and check the lines under `<-`:
    - `/volume1/data`: the shared folder with your downloads and your library. It has to exist, DSM does not
      create it.
    - `PUID`: the DSM user namarr writes as. `1026` is usually the first user; `id <name>` over SSH shows it.
      The user needs write access to the shared folder.
4. Skip the web portal settings and finish. The first start downloads the image, which takes a few minutes.
5. Get the [setup code](#the-setup-code) and open `http://<address of your NAS>:8420`.

**Update:** **Container Manager › Image**, update `namarr`; or stop the project and build it again.

## Unraid

namarr is not in the Community Applications yet; one command fetches the template. In Unraid's **terminal**
(icon at the top right):

```bash
wget -O /boot/config/plugins/dockerMan/templates-user/my-namarr.xml https://raw.githubusercontent.com/firsttris/namarr/main/docker/unraid/namarr.xml
```

1. **Docker › Add Container**, choose `namarr` under **Template**.
2. Check the folder with your downloads and your library, then **Apply**.
3. Get the [setup code](#the-setup-code), then click the `namarr` icon and **WebUI**.

namarr runs as `nobody:users` (99:100), like most containers on Unraid, and lets the group `users` write
(`UMASK` 002), so you can move and delete the renamed files over the network.

**Update:** **Docker › Check for Updates**, then **apply update**.

## TrueNAS

Needs TrueNAS SCALE 24.10 or newer; older versions run apps with Kubernetes.

1. **Datasets:** note the path of the dataset with your downloads and your library, for example
   `/mnt/tank/data`, and give the user `apps` (568) write access to it (**Edit** under *Permissions*).
2. **Apps › Discover Apps**, the menu **⋮** next to **Custom App**, **Install via YAML**. Name: `namarr`.
3. Paste the content of
   [`docker/truenas/compose.yml`](https://raw.githubusercontent.com/firsttris/namarr/main/docker/truenas/compose.yml)
   and put your path into the line under `<-`, then save.
4. Get the [setup code](#the-setup-code) and open `http://<address of your NAS>:8420`.

The database is in the volume `config` on the pool of your apps. Datasets with NFSv4 ACLs may refuse to set
timestamps on a copy; namarr then keeps the copy with the time of copying.

**Update:** **Apps › namarr**, pull the images again and restart the app.

## Good to know

- **Port 8420 is taken:** change the left number in `"8420:8420"` (Unraid: **WebUI**), and use it in the browser.
- **`EACCES: permission denied`** on a file: the user in `PUID`/`PGID` may not write there. Give it access to the
  folder, or enter the user the files belong to.
- **Download client on the same NAS:** it often sees the files under another path. `NAMARR_PATH_MAP`
  translates it, see [Download client hook](automation.md#download-client-hook).
- **From the internet:** put a reverse proxy with HTTPS in front, or use a VPN. Do not forward port 8420 in your
  router.
- **Backup:** see [Updates and backup](installation.md#updates-and-backup).

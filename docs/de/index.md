---
title: Der selbst gehostete Umbenenner für Filme, Serien, Anime und Musik
description: >-
  namarr benennt Filme, Serien, Anime und Musik auf deinem eigenen Server um: Abgleich wie in FileBot
  mit TMDB, TheTVDB, TVmaze, AniDB und MusicBrainz, Regeln wie in ReNamer für alles andere. Jede
  Änderung beginnt als Vorschau und lässt sich rückgängig machen.
hide:
  - navigation
  - toc
---

<!-- German start page: the text and order of ../index.md; change both together. -->

<div class="showcase-hero" markdown>

<p class="showcase-kicker">Selbst gehosteter Umbenenner</p>

# Jede Datei richtig benannt. { #every-file-named-right }

<p class="showcase-claim">Filme, Serien, Anime und Musik werden in einer echten Metadatenbank nachgeschlagen,
umbenannt und dorthin verschoben, wo Plex, Jellyfin, Emby und Kodi sie erwarten. Jede Änderung beginnt als
Vorschau, und jede Änderung lässt sich rückgängig machen.</p>

[Loslegen](../installation.md){ .md-button .md-button--primary } [Quellcode auf GitHub](https://github.com/firsttris/namarr){ .md-button }

<p class="showcase-hinweis" markdown>Ein Docker-Container, Open Source, eine Alternative zu FileBot für deinen Heimserver. [Alle Seiten im Überblick](overview.md)</p>

</div>

<div class="showcase-shot showcase-shot--hero" markdown>
![Die Seite „Umbenennen“ von namarr: eine Staffel Severance mit alten und neuen Namen nebeneinander, die Sample-Datei übersprungen und der Knopf, der sieben Dateien verschiebt](../screenshot-workbench.png){ width="1600" height="960" }
</div>

<div class="showcase-feature showcase-feature--ganz showcase-feature--flip" markdown>
<div markdown>
<span class="showcase-kicker">Abgleich</span>

## Vom Release-Namen zum Namen in der Mediathek { #from-release-name-to-library-name }

`Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv` wird in TMDB, TheTVDB, TVmaze oder AniDB nachgeschlagen,
mit Treffer und Trefferquote. IDs in Ordnernamen (`{tmdb-1399}`, `[tvdbid-72073]`) werden direkt gelesen,
ffprobe ergänzt Auflösung und Codec, wo der Name sie nicht nennt. Die Seite „Umbenennen“ zeigt zuerst
alt → neu wie oben, und nichts wird bewegt, bis du den Knopf drückst; ist ein Treffer falsch, wählst du einen anderen.

[Metadatenquellen](../metadata.md) · [Die Liste](../workbench.md#the-list)
</div>
<div class="showcase-shot" markdown>
![namarr benennt Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv um in Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv, Treffer bei TMDB mit 92 %](../banner-light.png#only-light){ width="1280" height="360" loading="lazy" }
![namarr benennt Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv um in Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv, Treffer bei TMDB mit 92 %](../banner.png#only-dark){ width="1280" height="360" loading="lazy" }
</div>
</div>

<div class="showcase-feature" markdown>
<div markdown>
<span class="showcase-kicker">Übersicht und Eingang</span>

## Vom Download in die Mediathek, ganz von allein { #from-download-to-library-on-its-own }

Überwachte Ordner warten auf fertige Downloads, der Hook für qBittorrent, SABnzbd und NZBGet startet einen
Job, sobald einer fertig ist. Sichere Treffer laufen durch, unsichere warten im Eingang auf deine Freigabe.

[Überwachte Ordner](../automation.md#watch-folders) · [Eingang](../automation.md#inbox)
</div>
<div class="showcase-shot" markdown>
![Die Übersicht von namarr: heute umbenannt, Eingang, automatisch zugeordnet und rückgängig machbar, drei Dateien warten auf Freigabe, zwei überwachte Ordner und die letzten Jobs](../screenshot-dashboard.png){ width="1600" height="960" loading="lazy" }
</div>
</div>

<div class="showcase-feature showcase-feature--flip" markdown>
<div markdown>
<span class="showcase-kicker">Mediathek</span>

## Was da ist und was daran nicht stimmt { #what-is-there-and-what-is-wrong-with-it }

Filme, Serien, Filmreihen und Alben mit dem, was fehlt, doppelt oder falsch benannt ist. Videos, die
besser sein könnten, was den Platz belegt, eine Tabelle zum Aufräumen und das Umwandeln in H.265 oder AV1,
wobei das Original bleibt, bis du es löschst. Mit Quasarr suchst du Fehlendes oder eine bessere Version direkt dort.

[Mediathek](../library.md) · [Geht besser](../library.md#could-be-better) · [Aufräumen](../library.md#clean-up) · [Quasarr](../automation.md#quasarr)
</div>
<div class="showcase-shot" markdown>
![Die Mediathek von namarr: sieben Filme und Serien, markiert mit fehlenden Folgen, einem Duplikat und falschen Namen](../screenshot-library.png){ width="1600" height="960" loading="lazy" }
![Die Mediathek von namarr: fünf Alben mit Cover, bei einem fehlt ein Lied](../screenshot-albums.png){ .showcase-next width="1600" height="960" loading="lazy" }
</div>
</div>

<div class="showcase-center" markdown>

<span class="showcase-kicker">Funktionen</span>

## Alles zwischen Download und Mediathek { #everything-between-download-and-library }

</div>

<div class="showcase-cards showcase-cards--sechs" markdown>
<div markdown>
**Immer rückgängig**

Je Datei, je Job oder alles seit einem Tag, solange das Ziel unverändert ist.
[Aktionen](../workbench.md#actions)
</div>
<div markdown>
**Konflikte**

Überspringen, überschreiben (die alte Datei kommt in den Papierkorb), Suffix anhängen oder *Bessere behalten* nach Auflösung, Quelle, HDR, Codec und Ton.
[Konflikte](../workbench.md#conflicts)
</div>
<div markdown>
**Dein Namensformat**

Plex, Jellyfin, Emby und Kodi sind eingebaut, dazu deine eigene Vorlage oder das Format, das aus deiner Mediathek erkannt wird.
[Formate](../workbench.md#formats)
</div>
<div markdown>
**Regeln**

16 Regeln wie in ReNamer für alles andere: ersetzen, Regex, nummerieren, Fotos nach EXIF-Datum.
[Regeln](../workbench.md#rules)
</div>
<div markdown>
**Musik**

Alben werden nach Tags, Titelzahl und Längen mit MusicBrainz abgeglichen; Dateien werden nur geändert, wenn du Tags schreiben lässt.
[Musik](../workbench.md#music)
</div>
<div markdown>
**Nach dem Job**

Jellyfin, Emby und Plex lesen die Mediathek neu ein; Nachricht per ntfy, Gotify, Telegram, Discord oder Webhook.
[Nach dem Job](../automation.md#after-a-job)
</div>
</div>

<div class="showcase-center" markdown>

## Und warum namarr? { #and-why-namarr }

<p class="showcase-claim">Deine Mediathek verdient bessere Namen als <code>Show.S02E01.1080p.WEB.h264-GRP.mkv</code>.</p>

</div>

<div class="showcase-cards showcase-cards--sechs" markdown>
<div markdown>
**Vorschau statt „Vertrau mir“**

Jeder Name zeigt alt → neu mit Treffer, Trefferquote und Begründung.
</div>
<div markdown>
**Direkt bei deinen Downloads**

Ein Container für amd64 und arm64 mit SQLite, ffmpeg und ffprobe darin, oder ein AppImage für deinen Linux-Desktop. [Installation](../installation.md)
</div>
<div markdown>
**Alle Quellen**

TMDB, TheTVDB, TVmaze, AniDB und MusicBrainz; Serien und Filme aus verschiedenen.
</div>
<div markdown>
**Auch für Agenten**

Ein MCP-Server: Ein Agent sieht die Vorschau, korrigiert, benennt um und macht rückgängig wie du. [KI-Agenten](../automation.md#ai-agents-mcp)
</div>
<div markdown>
**Deutsch und Englisch**

Die Oberfläche und jede Meldung des Servers in beiden Sprachen.
</div>
<div markdown>
**Open Source**

AGPL-3.0; Issues und Pull Requests sind willkommen. [Entwicklung](../development.md)
</div>
</div>

<div class="showcase-hero" markdown>

## Deine Mediathek. <span class="showcase-akzent">Richtig benannt.</span> { #your-library-named-right }

<p class="showcase-claim">Hol dir die Beispiel-Datei für Compose, trage deinen Medienordner ein und starte:</p>

```bash
curl -o compose.yml https://raw.githubusercontent.com/firsttris/namarr/main/docker/compose.example.yml
docker compose up -d
docker compose logs namarr    # der Einrichtungscode für den ersten Besuch
```

[Installieren](../installation.md){ .md-button .md-button--primary } [Quellcode auf GitHub](https://github.com/firsttris/namarr){ .md-button }

</div>

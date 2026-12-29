"""Makes the audio fixtures of the tag tests: a generated sine tone (ffmpeg), tagged with mutagen.

No copyrighted material. mutagen is an independent implementation, so the fixtures also check namarr's reader.
Run in this folder: python3 make.py (needs ffmpeg and `pip install mutagen`).
"""

import base64
import os
import subprocess
import tempfile

from mutagen.flac import FLAC, Picture
from mutagen.id3 import APIC, CHAP, COMM, CTOC, GEOB, ID3, POPM, PRIV, TALB, TCON, TDAT, TDRC, TIT2, TPE1, TPE2
from mutagen.id3 import TPOS, TRCK, TXXX, TYER, UFID, USLT, CTOCFlags
from mutagen.mp4 import MP4, MP4Cover, MP4FreeForm
from mutagen.oggopus import OggOpus
from mutagen.oggvorbis import OggVorbis

TMP = tempfile.mkdtemp()


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


ffmpeg("-f", "lavfi", "-i", "color=c=red:s=8x8", "-frames:v", "1", f"{TMP}/c.png")
PNG = open(f"{TMP}/c.png", "rb").read()
CHAPTERS = f"{TMP}/chapters.txt"
with open(CHAPTERS, "w") as f:
    f.write(";FFMETADATA1\n")
    for start, end, title in [(0, 500, "Eins"), (500, 1000, "Zwei")]:
        f.write(f"[CHAPTER]\nTIMEBASE=1/1000\nSTART={start}\nEND={end}\ntitle={title}\n")


def tone(name, *args):
    ffmpeg("-f", "lavfi", "-i", "sine=f=440:d=1", *args[:0], "-fflags", "+bitexact", *args, name)


def id3_frames(tags, version):
    for frame in [
        TIT2(encoding=1, text="Alt Titel"),
        TPE1(encoding=1, text="Alt Künstler"),
        TPE2(encoding=1, text="Alt Albumkünstler"),
        TALB(encoding=1, text="Alt Album"),
        TRCK(encoding=0, text="3/9"),
        TPOS(encoding=0, text="1/2"),
        TCON(encoding=0, text="Rock"),
        COMM(encoding=1, lang="deu", desc="", text="Kommentar"),
        USLT(encoding=1, lang="deu", desc="", text="Zeile eins\nZeile zwei"),
        TXXX(encoding=1, desc="replaygain_track_gain", text="-3.00 dB"),
        PRIV(owner="player", data=b"\x00\x01\xff\xfe"),
        POPM(email="a@b.test", rating=200, count=3),
        GEOB(encoding=0, mime="x/y", filename="f", desc="d", data=b"123"),
        APIC(encoding=0, mime="image/png", type=3, desc="front", data=PNG),
        CHAP(element_id="c1", start_time=0, end_time=500, sub_frames=[TIT2(encoding=1, text="Eins")]),
        CTOC(element_id="toc", flags=CTOCFlags.TOP_LEVEL, child_element_ids=["c1"], sub_frames=[]),
        UFID(owner="http://musicbrainz.org", data=b"00000000-0000-0000-0000-000000000001"),
        TXXX(encoding=1, desc="MusicBrainz Album Id", text="00000000-0000-0000-0000-000000000002"),
    ]:
        tags.add(frame)
    if version == 4:
        tags.add(TDRC(encoding=0, text="1999-02-03"))
    else:
        tags.add(TYER(encoding=0, text="1999"))
        tags.add(TDAT(encoding=0, text="0302"))


for name, version in [("v24.mp3", 4), ("v23.mp3", 3)]:
    tone(name, "-c:a", "libmp3lame", "-b:a", "32k", "-id3v2_version", "0", "-write_xing", "0")
    tags = ID3()
    id3_frames(tags, version)
    tags.save(name, v2_version=version, v1=2 if version == 3 else 0, padding=lambda _: 256)


def vorbis(file):
    picture = Picture()
    picture.data, picture.type, picture.mime, picture.desc = PNG, 3, "image/png", "front"
    for key, value in {
        "title": "Alt Titel",
        "artist": "Alt Künstler",
        "albumartist": "Alt Albumkünstler",
        "album": "Alt Album",
        "tracknumber": "3",
        "tracktotal": "9",
        "discnumber": "1",
        "disctotal": "2",
        "date": "1999-02-03",
        "genre": "Rock",
        "comment": "Kommentar",
        "lyrics": "Zeile eins\nZeile zwei",
        "replaygain_track_gain": "-3.00 dB",
        "musicbrainz_trackid": "00000000-0000-0000-0000-000000000001",
        "musicbrainz_albumid": "00000000-0000-0000-0000-000000000002",
        "chapter000": "00:00:00.000",
        "chapter000name": "Eins",
    }.items():
        file[key] = value
    return picture


tone("rich.flac", "-c:a", "flac", "-ar", "8000")
flac = FLAC("rich.flac")
flac.add_picture(vorbis(flac))
flac.save(padding=lambda _: 256)

for name, codec, cls in [("rich.ogg", ["-c:a", "libvorbis"], OggVorbis), ("rich.opus", ["-c:a", "libopus", "-b:a", "24k"], OggOpus)]:
    tone(name, *codec)
    ogg = cls(name)
    ogg["metadata_block_picture"] = base64.b64encode(vorbis(ogg).write()).decode()
    ogg.save()


def mp4(file):
    for key, value in {
        "\xa9nam": ["Alt Titel"],
        "\xa9ART": ["Alt Künstler"],
        "aART": ["Alt Albumkünstler"],
        "\xa9alb": ["Alt Album"],
        "trkn": [(3, 9)],
        "disk": [(1, 2)],
        "\xa9day": ["1999-02-03"],
        "\xa9gen": ["Rock"],
        "\xa9cmt": ["Kommentar"],
        "\xa9lyr": ["Zeile eins\nZeile zwei"],
        "covr": [MP4Cover(PNG, MP4Cover.FORMAT_PNG)],
        "cpil": True,
        "tmpo": [120],
        "----:com.apple.iTunes:replaygain_track_gain": [MP4FreeForm(b"-3.00 dB")],
        "----:com.apple.iTunes:MusicBrainz Track Id": [MP4FreeForm(b"00000000-0000-0000-0000-000000000001")],
        "----:com.apple.iTunes:MusicBrainz Album Id": [MP4FreeForm(b"00000000-0000-0000-0000-000000000002")],
    }.items():
        file[key] = value


# faststart: the audio follows the tags and moves when they grow; the other has its tags at the end
for name, flags in [("faststart.m4a", ["-movflags", "+faststart"]), ("tail.m4a", [])]:
    tone(name, "-i", CHAPTERS, "-map_chapters", "1", "-c:a", "aac", "-b:a", "32k", *flags)
    file = MP4(name)
    mp4(file)
    file.save(padding=lambda _: 0)

#!/usr/bin/env bash
# Makes the test media the browser checks use: a spoken recording (fed to the
# browser as a fake microphone) and a photographed "page". Needs ffmpeg built
# with flite and drawtext.
set -euo pipefail
out="${1:?usage: make-media.sh <directory>}"
mkdir -p "$out"

ffmpeg -v error -y -f lavfi -i "flite=text='This morning I walked along the river and thought about the move. I am still not sure about Lisbon. I should call my sister tonight and ask what she thinks. On a different subject, I keep meaning to start running again. Maybe tomorrow morning before work. The journal app is coming along and I recorded this entry with it.':voice=slt" -ar 48000 -ac 1 "$out/walk.wav"

font="$(fc-list : file | grep -iE 'DejaVuSans.ttf' | head -1 | cut -d: -f1)"
printf 'Tuesday 24 November\n\nCoffee with Aviv near the old port.\nHe thinks I should take the Lisbon job.\nI am not sure. I want to sleep on it.' > "$out/page.txt"
ffmpeg -v error -y -f lavfi -i color=c=0xf7f3e8:s=1400x900 -vf "drawtext=fontfile=$font:textfile=$out/page.txt:fontsize=52:fontcolor=0x1b2140:x=90:y=110:line_spacing=28" -frames:v 1 "$out/page.jpg"
echo "Wrote $out/walk.wav and $out/page.jpg"

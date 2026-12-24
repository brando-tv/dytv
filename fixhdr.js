const fs = require('fs');
let s = fs.readFileSync('out/playlist.m3u', 'utf8');
if (s.startsWith('#EXTM3U\n') || s.match(/^#EXTM3U [\r\n]/) || s.startsWith('#EXTM3U\r\n')) {
  s = s.replace(/^#EXTM3U[^\n]*\n/, '#EXTM3U x-tvg-url="https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz"\n');
  fs.writeFileSync('out/playlist.m3u', s);
  console.log('HEADER SET:', s.split('\n')[0]);
} else {
  console.log('NO-OP, first line:', s.split('\n')[0]);
}

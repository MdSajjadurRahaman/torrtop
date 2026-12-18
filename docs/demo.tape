# Records docs/demo.gif with VHS (https://github.com/charmbracelet/vhs).
# Run it in a folder that has sintel.torrent, with torrtop on the PATH.
Output demo.gif
Set Shell bash
Set FontSize 20
Set Width 1200
Set Height 1100
Set Padding 24
Set Theme "TokyoNight"
Set Framerate 20
Set TypingSpeed 60ms
Set WaitTimeout 8m

# Not shown: the first part of the download, so that there is something to see.
Hide
Type "PS1='> '; export COLORTERM=truecolor; clear"
Enter
Wait
Type "torrtop --all sintel.torrent"
Enter
Wait+Screen /left/
Enter
Wait+Screen /(2[5-9]|[3-6][0-9])(\.[0-9])?%/
Show

Sleep 4s
Type "w"
Sleep 3500ms
Escape
Sleep 1s
Type "v"
Sleep 3s
Type "t"
Sleep 1500ms
Type "t"
Sleep 1500ms
Type "t"
Sleep 1500ms

#!/bin/bash
# Temporary: runs test/diag.js without a display and under several window managers.
sudo apt-get install -y -qq xvfb wmctrl openbox xfwm4 mutter weston dbus-x11 > /dev/null 2>&1
export XDG_RUNTIME_DIR=$(mktemp -d)
node test/diag.js headless
x() { xvfb-run -a -s "-screen 0 1920x1080x24" dbus-run-session -- bash -c "$2 sleep 3; node test/diag.js $1 --ozone-platform=x11"; }
x x11-openbox "openbox > /tmp/openbox.log 2>&1 &"
x x11-xfwm4 "xfwm4 > /tmp/xfwm4.log 2>&1 &"
dbus-run-session -- bash -c "mutter --headless --wayland --no-x11 --virtual-monitor 1920x1080 --wayland-display wl-m > /tmp/mutter-wl.log 2>&1 & sleep 5; WAYLAND_DISPLAY=wl-m node test/diag.js wayland-mutter --ozone-platform=wayland"
weston --backend=headless --width=1920 --height=1080 --socket=wl-w > /tmp/weston.log 2>&1 &
sleep 3; WAYLAND_DISPLAY=wl-w node test/diag.js wayland-weston --ozone-platform=wayland
kill %1
sed -i 's|^  settings = readSettings.*|&\n  document.documentElement.dataset.settings ??= performance.now();|' extension/content.js
npx playwright test --reporter=list --workers=1 early -g "hotkey 7..$" | grep EARLY | sort | uniq -c
echo EARLY eight workers
npx playwright test --reporter=list --workers=8 early -g "hotkey [1-6]..$" | grep EARLY | sort | uniq -c
git checkout extension
rm test/e2e/early.test.js
true

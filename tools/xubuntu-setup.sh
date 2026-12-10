#!/usr/bin/env bash
# ============================================================================
#  IRLControl — streaming PC setup for Xubuntu / Ubuntu (one-shot script)
#
#  Installs ONLY standard OS components. No IRLControl software is installed:
#  the hosted panel connects to this PC through OBS's own WebSocket server,
#  a Cloudflare Tunnel, and (optionally) the OS SNMP service.
#
#  Usage (on the streaming PC):
#    bash xubuntu-setup.sh                # interactive: asks what you need
#    bash xubuntu-setup.sh --all          # everything
#
#  Flags: --with-obs --with-snmp --with-wol --vnc-port N --novnc-port N
# ============================================================================
set -euo pipefail

# ------------------------------------------------------------------ options
WITH_OBS=false; WITH_SNMP=false; WITH_WOL=false
VNC_PORT=5900; NOVNC_PORT=6080

while [[ $# -gt 0 ]]; do
  case "$1" in
    --all)        WITH_OBS=true; WITH_SNMP=true; WITH_WOL=true ;;
    --with-obs)   WITH_OBS=true ;;
    --with-snmp)  WITH_SNMP=true ;;
    --with-wol)   WITH_WOL=true ;;
    --vnc-port)   VNC_PORT="$2"; shift ;;
    --novnc-port) NOVNC_PORT="$2"; shift ;;
    *) echo "unknown option: $1"; exit 1 ;;
  esac
  shift
done

[[ $EUID -eq 0 ]] || { echo "Run with sudo:  sudo bash $0"; exit 1; }
DESKTOP_USER="${SUDO_USER:-$USER}"

echo "== IRLControl streaming-PC setup =="
echo "user: $DESKTOP_USER   vnc: $VNC_PORT   novnc: $NOVNC_PORT"

# ------------------------------------------------------------------ packages
PKGS=(x11vnc novnc websockify)
$WITH_OBS  && PKGS+=(obs-studio)
$WITH_SNMP && PKGS+=(snmpd)

echo "== installing: ${PKGS[*]} =="
apt update -qq
apt install -y "${PKGS[@]}"
$WITH_WOL && apt install -y ethtool

# ------------------------------------------------------------------ VNC auth
echo "== VNC password =="
while true; do
  read -rsp "Choose a VNC password (min 8 chars): " VNC_PASS && echo
  [[ ${#VNC_PASS} -ge 8 ]] && break
  echo "too short, try again"
done
sudo -u "$DESKTOP_USER" mkdir -p "/home/$DESKTOP_USER/.vnc"
sudo -u "$DESKTOP_USER" x11vnc -storepasswd "$VNC_PASS" "/home/$DESKTOP_USER/.vnc/passwd"
unset VNC_PASS

# ------------------------------------------------- x11vnc autostart (in session)
AUTOSTART_DIR="/home/$DESKTOP_USER/.config/autostart"
mkdir -p "$AUTOSTART_DIR"
cat > "$AUTOSTART_DIR/x11vnc.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=x11vnc (IRLControl)
Exec=x11vnc -forever -localhost -rfbauth /home/$DESKTOP_USER/.vnc/passwd -display :0 -noxdamage -repeat
X-GNOME-Autostart-enabled=true
EOF
chown -R "$DESKTOP_USER:$DESKTOP_USER" "$AUTOSTART_DIR"
echo "x11vnc: will start with your desktop session (localhost-only)."
echo "  start it NOW manually with:"
echo "  sudo -u $DESKTOP_USER x11vnc -forever -localhost -rfbauth /home/$DESKTOP_USER/.vnc/passwd -display :0 &"

# ------------------------------------------------- websockify (system service)
cat > /etc/systemd/system/websockify.service <<EOF
[Unit]
Description=noVNC websocket bridge (IRLControl)
After=network.target

[Service]
ExecStart=/usr/bin/websockify --web /usr/share/novnc $NOVNC_PORT localhost:$VNC_PORT
Restart=always
RestartSec=3
User=nobody

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now websockify
echo "websockify: running on port $NOVNC_PORT"

# ------------------------------------------------- SNMP (optional, agent-free monitoring)
if $WITH_SNMP; then
  read -rsp "SNMP community string (used as a password by the panel): " COMM && echo
  cat > /etc/snmp/snmpd.conf <<EOF
agentAddress udp:161
rocommunity $COMM
sysname $(hostname)
EOF
  systemctl restart snmpd
  systemctl enable snmpd
  echo "snmpd: running on udp/161 — enter this community string in the IRLControl panel:"
  echo "  $COMM"
  echo "  NOTE: the panel host must be able to reach udp/161 on this PC"
  echo "  (router port-forward of udp/161, or run the panel inside your network)."
fi

# ------------------------------------------------- Wake-on-LAN (optional)
if $WITH_WOL; then
  IFACE=$(ip -o route show default | head -1 | awk '{print $5}')
  cat > /etc/systemd/system/irl-wol.service <<EOF
[Unit]
Description=Enable Wake-on-LAN
After=network.target

[Service]
Type=oneshot
ExecStart=/usr/sbin/ethtool -s $IFACE wol g
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now irl-wol
  ethtool -s "$IFACE" wol g 2>/dev/null || true
  echo "Wake-on-LAN: enabled on $IFACE (also enable 'Wake on LAN / Power On by PCI-E' in your BIOS!)"
  echo "  For the panel to wake this PC from the internet, your router must"
  echo "  forward UDP port 9 to this PC's LAN IP (give it a static DHCP lease)."
fi

# ------------------------------------------------- summary
LOCAL_IP=$(hostname -I | awk '{print $1}')
echo
echo "== DONE — enter these in the IRLControl panel =="
echo "  OBS WebSocket (direct, same network):   http://$LOCAL_IP:4455"
echo "  Remote desktop (browser, same network): http://$LOCAL_IP:$NOVNC_PORT/vnc.html"
echo
echo "== For access from anywhere (recommended) =="
echo "  Install cloudflared and create a Cloudflare Tunnel:"
echo "    obs.yourdomain.com  ->  http://localhost:4455"
echo "    vnc.yourdomain.com  ->  http://localhost:$NOVNC_PORT"
echo "  (full commands: IRLControl README -> 'Cloudflare Tunnel')"
echo
echo "  Then in the panel Settings:"
echo "    OBS WebSocket host: wss://obs.yourdomain.com   port: 443"
echo "    Remote access URL:  https://vnc.yourdomain.com/vnc.html"
echo
echo "== In OBS Studio =="
echo "  Tools -> WebSocket Server Settings -> Enable, set a STRONG password,"
echo "  Server Port 4455. Keep OBS running when you stream."

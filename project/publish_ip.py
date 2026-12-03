import sys
import socket
import time
import subprocess
import re
import paho.mqtt.client as mqtt

# Ensure UTF-8 output on Windows console
if sys.platform == 'win32':
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

# Configuration
MQTT_BROKER = "broker.hivemq.com"
MQTT_PORT   = 1883
MQTT_TOPIC  = "auscura/server/ip"
PUBLISH_INTERVAL = 30  # seconds

def get_all_ipv4():
    """Detects all active non-loopback IPv4 addresses on the host system, prioritizing active LAN outbound route."""
    ips = []
    primary_ip = None

    # Method 1 (Primary): UDP socket outbound route fallback (detects active LAN interface connected to gateway)
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        primary_ip = s.getsockname()[0]
        s.close()
        if primary_ip and not primary_ip.startswith('127.') and not primary_ip.startswith('169.254.'):
            ips.append(primary_ip)
    except Exception:
        pass

    # Method 2: ipconfig / ifconfig regex
    try:
        output = subprocess.check_output('ipconfig' if sys.platform == 'win32' else 'ifconfig', text=True, errors='ignore')
        matches = re.findall(r"(?:IPv4 Address|inet)[.\s]+:\s+([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)", output)
        for ip in matches:
            if not ip.startswith('127.') and not ip.startswith('169.254.') and ip not in ips:
                ips.append(ip)
    except Exception:
        pass

    # Method 3: PowerShell Get-NetIPAddress (Windows fallback)
    if sys.platform == 'win32':
        try:
            cmd = ['powershell', '-Command', 'Get-NetIPAddress -AddressFamily IPv4 | Select-Object -ExpandProperty IPAddress']
            output = subprocess.check_output(cmd, text=True, errors='ignore')
            for line in output.splitlines():
                ip = line.strip()
                if ip and '.' in ip and not ip.startswith('127.') and not ip.startswith('169.254.') and ip not in ips:
                    ips.append(ip)
        except Exception:
            pass

    # Priority scoring: Primary outbound active LAN IP first, physical subnets (10.x, 192.168.x) next, 172.x virtual subnets last
    def score_ip(ip):
        if primary_ip and ip == primary_ip:
            return 1000
        if ip.startswith('10.') or ip.startswith('192.168.'):
            return 100
        if ip.startswith('172.'):
            return 10
        return 1

    ips.sort(key=score_ip, reverse=True)
    return ips

def main():
    print(f"[Starting Multi-IPv4 Server Publisher (Realtime Mode)]")
    print(f"MQTT Broker: {MQTT_BROKER}:{MQTT_PORT}")
    print(f"MQTT Topic : {MQTT_TOPIC}\n")

    try:
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    except AttributeError:
        client = mqtt.Client()  # Fallback for paho-mqtt 1.x

    try:
        client.connect(MQTT_BROKER, MQTT_PORT, 60)
        client.loop_start()
    except Exception as e:
        print(f"Error: Failed to connect to MQTT Broker: {e}")
        return

    last_payload = None
    last_publish_time = 0

    try:
        while True:
            ipv4_list = get_all_ipv4()
            ip_payload = ",".join(ipv4_list) if ipv4_list else "127.0.0.1"
            now = time.time()
            timestamp = time.strftime('%Y-%m-%d %H:%M:%S')

            # Publish immediately if IP changes OR if 30 seconds have passed since last publish
            if ip_payload != last_payload or (now - last_publish_time) >= PUBLISH_INTERVAL:
                if ip_payload != last_payload:
                    print(f"[{timestamp}] ⚡ Realtime IP Change Detected! New Payload -> [{ip_payload}] (Retained)")
                else:
                    print(f"[{timestamp}] 📡 Periodic Publish -> [{ip_payload}] (Retained)")
                
                client.publish(MQTT_TOPIC, ip_payload, retain=True, qos=1)
                last_payload = ip_payload
                last_publish_time = now

            time.sleep(3)  # Poll network state every 3 seconds for instant detection
    except KeyboardInterrupt:
        print("\nStopping IP Publisher service...")
    finally:
        client.loop_stop()
        client.disconnect()
        print("Disconnected from MQTT broker.")

if __name__ == "__main__":
    main()

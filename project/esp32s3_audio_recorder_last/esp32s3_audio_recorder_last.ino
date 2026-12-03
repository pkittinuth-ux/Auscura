/*
 * XIAO ESP32-S3 Audio Recorder via WebSocket + Dynamic Multi-IPv4 Discovery via MQTT (HiveMQ)
 * Board  : Seeed Studio XIAO ESP32-S3 (Tools -> PSRAM: "OPI PSRAM")
 * Core   : esp32 by Espressif Systems v3.x (Uses ESP_I2S.h)
 * Library:
 *   - arduinoWebSockets by Markus Sattler
 *   - PubSubClient by Nick O'Leary
 *
 * Pinout (I2S Mic -> XIAO ESP32-S3):
 *   - GND -> GND
 *   - 3V3 -> 3V3
 *   - WS  -> D9 (GPIO 8)
 *   - SEL -> D2 (GPIO 3) [OUTPUT LOW as logic GND for Left channel]
 *   - SCK -> D8 (GPIO 7)
 *   - DO  -> D1 (GPIO 2)
 */

#include <WiFi.h>
#include <WebSocketsClient.h>
#include <PubSubClient.h>
#include <ESP_I2S.h>

// ==================== WiFi ====================
const char* ssid     = "Keane's iPhong";
const char* password = "Pasta1234";

// ==================== MQTT Broker (HiveMQ) ====================
const char* MQTT_BROKER = "broker.hivemq.com";
const int   MQTT_PORT   = 1883;
const char* MQTT_TOPIC  = "auscura/server/ip";

WiFiClient espClient;
PubSubClient mqttClient(espClient);

// ==================== WebSocket ====================
String WS_HOST      = "";
const int   WS_PORT = 8888;
const char* WS_PATH = "/?client=esp32";

WebSocketsClient webSocket;
bool wsConnected = false;
String lastReceivedIpPayload = "";

// ==================== I2S Microphone (XIAO ESP32-S3 Pins) ====================
#define SAMPLE_RATE   16000
#define I2S_SCK_IO    D8          // GPIO7  (SCK / BCLK)
#define I2S_WS_IO     D9          // GPIO8  (WS / LRCLK)
#define I2S_DI_IO     D1          // GPIO2  (DO / DATA IN)
#define MODE_PIN      D2          // GPIO3  (SEL: OUTPUT LOW = Left channel)

I2SClass i2s;

// ==================== Recording & Buffers ====================
#define I2S_READ_SIZE  1024
#define SEND_BUF_SIZE  4096

char i2sRawBuff[I2S_READ_SIZE];
uint8_t sendBuf[SEND_BUF_SIZE];
size_t  sendBufIdx = 0;

// ==================== State Machine ====================
enum State { IDLE, RECORDING };
State currentState = IDLE;

unsigned long recordStartTime = 0;

// Forward declarations
void startRecording();
void finishRecording();
void connectWebSocketToCandidateIPs(String ipListStr);

// ==================== WebSocket Callback ====================
void webSocketEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED:
      wsConnected = true;
      Serial.printf("[WS] Connected to Server at %s!\n", WS_HOST.c_str());
      break;
    case WStype_DISCONNECTED:
      wsConnected = false;
      Serial.println("[WS] Disconnected from server.");
      break;
    case WStype_TEXT: {
      String msg = "";
      for (size_t i = 0; i < length; i++) {
        msg += (char)payload[i];
      }
      msg.trim();
      Serial.printf("[WS] Server Command: %s\n", msg.c_str());

      if (msg == "start") {
        if (currentState == IDLE) {
          startRecording();
        }
      } else if (msg == "stop") {
        if (currentState == RECORDING) {
          if (sendBufIdx > 0) {
            webSocket.sendBIN(sendBuf, sendBufIdx);
            sendBufIdx = 0;
          }
          finishRecording();
        }
      }
      break;
    }
    case WStype_ERROR:
      Serial.println("[WS] WebSocket Error occurred");
      break;
    default:
      break;
  }
}

// ==================== Multi-IP Sequential Connection ====================
void connectWebSocketToCandidateIPs(String ipListStr) {
  if (wsConnected) return;

  Serial.printf("\n[MQTT] Received Server IPv4 List: [%s]\n", ipListStr.c_str());

  String candidates[10];
  int count = 0;
  int startIndex = 0;

  for (int i = 0; i <= ipListStr.length(); i++) {
    if (i == ipListStr.length() || ipListStr.charAt(i) == ',') {
      String ip = ipListStr.substring(startIndex, i);
      ip.trim();
      if (ip.length() > 0 && count < 10) {
        candidates[count++] = ip;
      }
      startIndex = i + 1;
    }
  }

  Serial.printf("[WS Discovery] Found %d candidate IPv4 address(es).\n", count);

  for (int idx = 0; idx < count; idx++) {
    String tryIp = candidates[idx];
    Serial.printf("[WS Discovery] [%d/%d] Trying connection -> ws://%s:%d%s ...\n",
                  idx + 1, count, tryIp.c_str(), WS_PORT, WS_PATH);

    WS_HOST = tryIp;
    webSocket.disconnect();
    webSocket.begin(WS_HOST.c_str(), WS_PORT, WS_PATH);
    webSocket.onEvent(webSocketEvent);
    webSocket.setReconnectInterval(5000);

    unsigned long startTime = millis();
    while (millis() - startTime < 3000) {
      webSocket.loop();
      if (wsConnected) {
        Serial.printf("[WS Discovery] SUCCESS! Connected to Server IP: %s\n", WS_HOST.c_str());
        return;
      }
      delay(50);
    }

    Serial.printf("[WS Discovery] Failed to connect to %s (timeout 3s). Trying next IP...\n", tryIp.c_str());
  }

  Serial.println("[WS Discovery] Could not connect to any candidate IP in list.");
  if (mqttClient.connected()) {
    Serial.println("[MQTT] Re-subscribing to topic 'auscura/server/ip' to fetch fresh retained payload...");
    mqttClient.unsubscribe(MQTT_TOPIC);
    mqttClient.subscribe(MQTT_TOPIC);
  }
}

// ==================== MQTT Callback ====================
void mqttCallback(char* topic, byte* payload, unsigned int length) {
  String newIpPayload = "";
  for (unsigned int i = 0; i < length; i++) {
    newIpPayload += (char)payload[i];
  }
  newIpPayload.trim();

  if (newIpPayload.length() > 0) {
    lastReceivedIpPayload = newIpPayload;
    if (!wsConnected) {
      connectWebSocketToCandidateIPs(lastReceivedIpPayload);
    }
  }
}

// ==================== MQTT Reconnect ====================
void reconnectMQTT() {
  if (mqttClient.connected()) return;

  Serial.print("[MQTT] Connecting to HiveMQ Broker...");
  String clientId = "XIAO-ESP32S3-Audio-" + String(random(0xffff), HEX);

  if (mqttClient.connect(clientId.c_str())) {
    Serial.println(" Connected!");
    mqttClient.subscribe(MQTT_TOPIC);
    Serial.printf("[MQTT] Subscribed to topic: %s\n", MQTT_TOPIC);
  } else {
    Serial.printf(" Failed, rc=%d. Will retry in loop\n", mqttClient.state());
  }
}

// ==================== WiFi ====================
void connectWiFi() {
  Serial.print("Connecting to WiFi");
  WiFi.mode(WIFI_STA);
  WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  Serial.println("\nWiFi Connected! Local IP: " + WiFi.localIP().toString());
}

// ==================== I2S (ESP_I2S API) ====================
void initI2S() {
  // Set D2 (GPIO3) to LOW as logic GND for mic SEL pin (Left channel)
  pinMode(MODE_PIN, OUTPUT);
  digitalWrite(MODE_PIN, LOW);

  Serial.print("Initializing I2S Microphone (XIAO ESP32-S3)...");

  i2s.setPins(I2S_SCK_IO, I2S_WS_IO, -1, I2S_DI_IO);
  if (!i2s.begin(I2S_MODE_STD, SAMPLE_RATE, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO, I2S_STD_SLOT_LEFT)) {
    Serial.println("\nFailed initializing I2S!");
    while (true) delay(1000);
  }

  Serial.println("\nI2S init success!");
}

// ==================== State: RECORDING ====================
void startRecording() {
  recordStartTime = millis();
  currentState    = RECORDING;
  sendBufIdx      = 0;

  webSocket.sendTXT("start");
  Serial.println("\n[RECORDING & STREAMING] Started via WebSocket...");
}

void doRecording() {
  unsigned long elapsed = millis() - recordStartTime;

  if (elapsed >= 300000) { // 5 minutes max
    Serial.println("[RECORDING] Safety timeout reached (5 minutes). Stopping...");
    if (sendBufIdx > 0) {
      webSocket.sendBIN(sendBuf, sendBufIdx);
      sendBufIdx = 0;
    }
    finishRecording();
    return;
  }

  size_t bytes_read = i2s.readBytes(i2sRawBuff, I2S_READ_SIZE);
  if (bytes_read == 0) return;

  int32_t* samples = (int32_t*)i2sRawBuff;
  size_t sample_count = bytes_read / 4;

  for (size_t i = 0; i < sample_count; i++) {
    int32_t sample32 = samples[i];
    int16_t sample16 = sample32 >> 14;

    sendBuf[sendBufIdx++] = sample16 & 0xFF;         // LSB
    sendBuf[sendBufIdx++] = (sample16 >> 8) & 0xFF;  // MSB

    if (sendBufIdx >= SEND_BUF_SIZE) {
      while (!webSocket.sendBIN(sendBuf, sendBufIdx)) {
        webSocket.loop();
        delay(1);
        if (!wsConnected) break;
      }
      sendBufIdx = 0;
    }
  }

  static unsigned long lastPrint = 0;
  if (millis() - lastPrint >= 1000) {
    lastPrint = millis();
    Serial.printf("  [REC & STREAM] %lu sec\n", elapsed / 1000);
  }
}

void finishRecording() {
  webSocket.sendTXT("end");
  Serial.println("[RECORDING] Complete! Sent 'end' to server.");
  currentState = IDLE;
  Serial.println("\nSystem Ready — Waiting for WebSocket command...");
}

// ==================== Setup ====================
void setup() {
  Serial.begin(115200);
  delay(1000);

  Serial.println("=== XIAO ESP32-S3 Audio Recorder with Multi-IPv4 Discovery ===");

  connectWiFi();

  mqttClient.setServer(MQTT_BROKER, MQTT_PORT);
  mqttClient.setCallback(mqttCallback);

  initI2S();

  Serial.println("Waiting for Server IPv4 List from MQTT...");
}

// ==================== Loop ====================
void loop() {
  if (!mqttClient.connected()) {
    reconnectMQTT();
  }
  mqttClient.loop();

  if (wsConnected) {
    webSocket.loop();
  } else if (lastReceivedIpPayload.length() > 0) {
    static unsigned long lastRetry = 0;
    if (millis() - lastRetry > 10000) {
      lastRetry = millis();
      connectWebSocketToCandidateIPs(lastReceivedIpPayload);
    }
  }

  switch (currentState) {
    case IDLE:
      break;

    case RECORDING:
      doRecording();
      break;
  }
}
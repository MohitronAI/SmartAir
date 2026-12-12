
#include <ESP8266WiFi.h>
#include <ESP8266HTTPClient.h>
#include <WiFiClientSecureBearSSL.h>
#include <WiFiManager.h>

#include <Wire.h>
#include <Adafruit_ADS1X15.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <DHT.h>
#include <math.h>
#include <stdio.h>
#include <stdint.h>
#include <string.h>
#include <time.h>

#if defined(__has_include)
  #if __has_include("device_secrets.h")
    #include "device_secrets.h"
  #endif
#endif

// ==================================================
// SMARTAIR MODULE CONFIGURATION
// ==================================================

#ifndef MODULE_ID
  #define MODULE_ID "SMARTAIR-001"
#endif

#ifndef SMARTAIR_API_URL
  #define SMARTAIR_API_URL "http://10.15.55.203:5000/api/device/readings"
#endif

#ifndef SMARTAIR_DEVICE_SECRET
  #define SMARTAIR_DEVICE_SECRET ""
#endif

#ifndef SMARTAIR_ROOT_CA
  #define SMARTAIR_ROOT_CA ""
#endif

const char* SETUP_AP_PASSWORD = "SmartAir123";

// ==================================================
// PIN CONFIGURATION
// ==================================================

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_RESET -1

#define DHTPIN D4
#define DHTTYPE DHT22

#ifndef SMARTAIR_MQ7_STABILIZATION_MS
  #define SMARTAIR_MQ7_STABILIZATION_MS 0UL
#endif

#ifndef SMARTAIR_MQ9_STABILIZATION_MS
  #define SMARTAIR_MQ9_STABILIZATION_MS 0UL
#endif

#ifndef SMARTAIR_DHT_FAILURE_LIMIT
  #define SMARTAIR_DHT_FAILURE_LIMIT 3U
#endif

#ifndef SMARTAIR_ADC_FAILURE_LIMIT
  #define SMARTAIR_ADC_FAILURE_LIMIT 3U
#endif

#ifndef SMARTAIR_MQ_RAIL_FAILURE_LIMIT
  #define SMARTAIR_MQ_RAIL_FAILURE_LIMIT 20U
#endif

#ifndef SMARTAIR_MQ_IDENTICAL_READING_LIMIT
  #define SMARTAIR_MQ_IDENTICAL_READING_LIMIT 240U
#endif

#ifndef SMARTAIR_MQ_FULL_SCALE_RAW
  #define SMARTAIR_MQ_FULL_SCALE_RAW 32400
#endif

#ifndef SMARTAIR_ADC_RETRY_INTERVAL_MS
  #define SMARTAIR_ADC_RETRY_INTERVAL_MS 5000UL
#endif

#define ADS1115_ADDRESS 0x48
#define ADS1115_FULL_SCALE_VOLTS 4.096f

// ==================================================
// SENSOR AND DISPLAY OBJECTS
// ==================================================

Adafruit_ADS1115 ads;

Adafruit_SSD1306 display(
  SCREEN_WIDTH,
  SCREEN_HEIGHT,
  &Wire,
  OLED_RESET
);

DHT dht(DHTPIN, DHTTYPE);

// ==================================================
// SENSOR VARIABLES
// ==================================================

struct GasCalibrationConfig {
  bool configured;
  const char* calibratedAt;
  const char* method;
  const char* referenceGas;
  float referencePpm;
  float referenceTemperatureC;
  float referenceHumidityPercent;
  const char* parametersJson;
};

struct SensorUploadBuffers {
  char mq9RawText[16];
  char mq7RawText[16];
  char mq9VoltageText[20];
  char mq7VoltageText[20];
  char temperatureText[20];
  char humidityText[20];
  char mq7Calibration[512];
  char mq9Calibration[512];
  char payload[2048];
};

static SensorUploadBuffers sensorUploadBuffers;
static bool sensorUploadInProgress = false;

const GasCalibrationConfig MQ7_CALIBRATION = {
  false, nullptr, nullptr, nullptr, NAN, NAN, NAN, nullptr
};
const GasCalibrationConfig MQ9_CALIBRATION = {
  false, nullptr, nullptr, nullptr, NAN, NAN, NAN, nullptr
};

int16_t mq9Raw = -1;
int16_t mq7Raw = -1;

float mq9Voltage = NAN;
float mq7Voltage = NAN;

float temperature = NAN;
float humidity = NAN;
bool adsAvailable = false;

unsigned long deviceStartedAt = 0;
unsigned long dhtStartedAt = 0;
unsigned long mq7StartedAt = 0;
unsigned long mq9StartedAt = 0;
unsigned long lastAdsRetryAttempt = 0;

uint16_t adsConsecutiveFailures = 0;
uint16_t temperatureConsecutiveFailures = 0;
uint16_t humidityConsecutiveFailures = 0;
uint16_t mq9ZeroReadings = 0;
uint16_t mq9RailReadings = 0;
uint16_t mq9IdenticalReadings = 0;
uint16_t mq7ZeroReadings = 0;
uint16_t mq7RailReadings = 0;
uint16_t mq7IdenticalReadings = 0;
int16_t previousMq9Raw = -1;
int16_t previousMq7Raw = -1;
bool hasPreviousMq9Raw = false;
bool hasPreviousMq7Raw = false;

const char* adsHealth = "unknown";
const char* temperatureHealth = "unknown";
const char* humidityHealth = "unknown";
const char* mq9Health = "unknown";
const char* mq7Health = "unknown";
const char* adsFault = "none";
const char* temperatureFault = "none";
const char* humidityFault = "none";
const char* mq9Fault = "none";
const char* mq7Fault = "none";

// ==================================================
// SCREEN AND TIMING VARIABLES
// ==================================================

int currentScreen = 0;

unsigned long lastScreenChange = 0;
unsigned long lastSensorRead = 0;

const unsigned long SCREEN_INTERVAL = 5000;
const unsigned long SENSOR_INTERVAL = 2500;
const unsigned long UPLOAD_INTERVAL = 10000;
const unsigned long WIFI_RECONNECT_INTERVAL = 5000;
const uint16_t HTTP_TIMEOUT_MS = 1500;
const size_t MAX_HTTP_ERROR_BODY_LOG_BYTES = 192;

unsigned long lastUploadAttempt = 0;
unsigned long lastWiFiReconnectAttempt = 0;

// ==================================================
// WIFI SETUP SCREEN
// ==================================================

void showWiFiSetupScreen() {

  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);

  display.setCursor(0, 0);
  display.println("SMARTAIR WIFI SETUP");

  display.drawLine(0, 11, 128, 11, SSD1306_WHITE);

  display.setCursor(0, 19);
  display.println("Connect your phone to:");

  display.setCursor(0, 32);
  display.println("SmartAir-Setup-001");

  display.setCursor(0, 44);
  display.println("Password: SmartAir123");

  display.display();
}

// ==================================================
// WIFI CONFIGURATION CALLBACK
// ==================================================

void configModeCallback(WiFiManager* myWiFiManager) {

  Serial.println();
  Serial.println("WIFI CONFIGURATION MODE");

  Serial.print("Setup network: ");
  Serial.println(myWiFiManager->getConfigPortalSSID());

  Serial.println("Connect your phone or computer");
  Serial.println("to the SmartAir setup network.");

  showWiFiSetupScreen();
}

// ==================================================
// WIFI DIAGNOSTICS
// ==================================================

void printWiFiDiagnostics() {

  Serial.println();
  Serial.println("======================================");
  Serial.println("       SMARTAIR WIFI DIAGNOSTICS");
  Serial.println("======================================");

  Serial.print("Module ID: ");
  Serial.println(MODULE_ID);

  Serial.print("WiFi Status: ");

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("CONNECTED");
  } else {
    Serial.println("NOT CONNECTED");
  }

  Serial.print("Connected SSID: ");
  Serial.println(WiFi.SSID());

  Serial.print("IP Address: ");
  Serial.println(WiFi.localIP());

  Serial.print("MAC Address: ");
  Serial.println(WiFi.macAddress());

  Serial.print("Gateway IP: ");
  Serial.println(WiFi.gatewayIP());

  Serial.print("Subnet Mask: ");
  Serial.println(WiFi.subnetMask());

  Serial.print("WiFi Signal Strength: ");
  Serial.print(WiFi.RSSI());
  Serial.println(" dBm");

  Serial.print("Access Point BSSID: ");
  Serial.println(WiFi.BSSIDstr());

  Serial.println("======================================");
}

void printRuntimeDiagnostics(const char* stage) {
  Serial.print(stage);
  Serial.print(" uptime_ms=");
  Serial.print(millis());
  Serial.print(" wifi_status=");
  Serial.print((int)WiFi.status());
  Serial.print(" free_heap=");
  Serial.print(ESP.getFreeHeap());
  Serial.print(" free_cont_stack=");
  Serial.println(ESP.getFreeContStack());
}

// ==================================================
// WIFI PROVISIONING
// ==================================================

bool connectWiFi() {

  Serial.println();
  Serial.println("================================");
  Serial.println("SMARTAIR WIFI PROVISIONING");
  Serial.print("MODULE ID: ");
  Serial.println(MODULE_ID);
  Serial.println("================================");

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);

  WiFiManager wm;

  // Callback when configuration portal starts
  wm.setAPCallback(configModeCallback);

  // Temporary setup network
  const char* setupSSID = "SmartAir-Setup-001";

  Serial.println("Checking saved Wi-Fi credentials...");

  // Automatically connects using saved credentials.
  // If unavailable, starts the configuration portal.
  bool connected = wm.autoConnect(
    setupSSID,
    SETUP_AP_PASSWORD
  );

  if (!connected) {

    Serial.println("Wi-Fi connection failed!");

    return false;
  }

  Serial.println();
  Serial.println("WIFI CONNECTED!");

  // Print all network diagnostics
  printWiFiDiagnostics();

  return true;
}

// ==================================================
// WIFI RECONNECTION
// ==================================================

void maintainWiFiConnection(unsigned long now) {

  if (WiFi.status() == WL_CONNECTED) {
    return;
  }

  if (now - lastWiFiReconnectAttempt < WIFI_RECONNECT_INTERVAL) {
    return;
  }

  lastWiFiReconnectAttempt = now;
  Serial.println("Wi-Fi disconnected; reconnecting with saved credentials...");
  WiFi.reconnect();
}

// ==================================================
// WELCOME SCREEN
// ==================================================

void showWelcomeScreen() {

  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);

  display.setTextSize(2);
  display.setCursor(19, 3);
  display.println("WELCOME");

  display.drawLine(0, 23, 128, 23, SSD1306_WHITE);

  display.setTextSize(1);

  display.setCursor(17, 31);
  display.println("AIR QUALITY");

  display.setCursor(37, 42);
  display.println("MONITOR");

  display.setCursor(22, 55);
  display.println("Initializing...");

  display.display();
}

// ==================================================
// READ ALL SENSORS
// ==================================================

void incrementCounter(uint16_t& value) {
  if (value < UINT16_MAX) value++;
}

bool thresholdReached(uint16_t value, uint16_t threshold) {
  return threshold > 0 && value >= threshold;
}

bool isAdsAddressPresent() {
  Wire.beginTransmission(ADS1115_ADDRESS);
  return Wire.endTransmission() == 0;
}

bool initializeADS1115() {
  if (!isAdsAddressPresent() || !ads.begin(ADS1115_ADDRESS)) return false;
  ads.setGain(GAIN_ONE);
  return true;
}

void recordAdsFailure() {
  incrementCounter(adsConsecutiveFailures);
  adsHealth = thresholdReached(adsConsecutiveFailures, SMARTAIR_ADC_FAILURE_LIMIT)
    ? "fault"
    : "warning";
  adsFault = "adc_unavailable";
}

void updateDhtHealth(
  bool valid,
  uint16_t& failures,
  const char*& health,
  const char*& fault
) {
  if (valid) {
    failures = 0;
    health = "healthy";
    fault = "none";
    return;
  }

  incrementCounter(failures);
  health = thresholdReached(failures, SMARTAIR_DHT_FAILURE_LIMIT)
    ? "fault"
    : "warning";
  fault = "invalid_reading";
}

void updateMQHealth(
  int16_t raw,
  uint16_t& zeroReadings,
  uint16_t& railReadings,
  uint16_t& identicalReadings,
  int16_t& previousRaw,
  bool& hasPreviousRaw,
  const char*& health,
  const char*& fault
) {
  if (raw == 0) incrementCounter(zeroReadings);
  else zeroReadings = 0;
  if (raw >= SMARTAIR_MQ_FULL_SCALE_RAW) incrementCounter(railReadings);
  else railReadings = 0;

  if (hasPreviousRaw && raw == previousRaw) {
    incrementCounter(identicalReadings);
  } else {
    identicalReadings = 1;
    previousRaw = raw;
    hasPreviousRaw = true;
  }

  if (
    thresholdReached(zeroReadings, SMARTAIR_MQ_RAIL_FAILURE_LIMIT)
    || thresholdReached(railReadings, SMARTAIR_MQ_RAIL_FAILURE_LIMIT)
  ) {
    health = "warning";
    fault = "possible_disconnected";
  } else if (thresholdReached(identicalReadings, SMARTAIR_MQ_IDENTICAL_READING_LIMIT)) {
    health = "warning";
    fault = "possible_stuck";
  } else {
    health = "healthy";
    fault = "none";
  }
}

void updateADSAvailability(unsigned long now) {
  if (adsAvailable && !isAdsAddressPresent()) {
    adsAvailable = false;
    recordAdsFailure();
  }

  if (
    !adsAvailable
    && now - lastAdsRetryAttempt >= SMARTAIR_ADC_RETRY_INTERVAL_MS
  ) {
    lastAdsRetryAttempt = now;
    adsAvailable = initializeADS1115();
    if (adsAvailable) {
      adsConsecutiveFailures = 0;
      adsHealth = "healthy";
      adsFault = "none";
    } else {
      recordAdsFailure();
    }
  }

  if (adsAvailable) {
    adsConsecutiveFailures = 0;
    adsHealth = "healthy";
    adsFault = "none";
    if (mq7StartedAt == 0) mq7StartedAt = now;
    if (mq9StartedAt == 0) mq9StartedAt = now;
  }
}

void readMQ9Sensor() {
  if (!adsAvailable) {
    mq9Raw = -1;
    mq9Voltage = NAN;
    mq9Health = "unknown";
    mq9Fault = "adc_unavailable";
    mq9ZeroReadings = 0;
    mq9RailReadings = 0;
    mq9IdenticalReadings = 0;
    hasPreviousMq9Raw = false;
    return;
  }

  const int16_t raw = ads.readADC_SingleEnded(0);
  if (raw < 0) {
    mq9Raw = -1;
    mq9Voltage = NAN;
    mq9Health = "warning";
    mq9Fault = "sensor_unavailable";
    adsHealth = "warning";
    mq9ZeroReadings = 0;
    mq9RailReadings = 0;
    mq9IdenticalReadings = 0;
    hasPreviousMq9Raw = false;
    return;
  }

  mq9Raw = raw;
  mq9Voltage = raw * 0.000125f;
  if (!isfinite(mq9Voltage) || mq9Voltage < 0 || mq9Voltage > ADS1115_FULL_SCALE_VOLTS) {
    mq9Voltage = NAN;
    mq9Health = "warning";
    mq9Fault = "invalid_reading";
    mq9IdenticalReadings = 0;
    hasPreviousMq9Raw = false;
    return;
  }
  updateMQHealth(
    mq9Raw,
    mq9ZeroReadings,
    mq9RailReadings,
    mq9IdenticalReadings,
    previousMq9Raw,
    hasPreviousMq9Raw,
    mq9Health,
    mq9Fault
  );
}

void readMQ7Sensor() {
  if (!adsAvailable) {
    mq7Raw = -1;
    mq7Voltage = NAN;
    mq7Health = "unknown";
    mq7Fault = "adc_unavailable";
    mq7ZeroReadings = 0;
    mq7RailReadings = 0;
    mq7IdenticalReadings = 0;
    hasPreviousMq7Raw = false;
    return;
  }

  const int16_t raw = ads.readADC_SingleEnded(1);
  if (raw < 0) {
    mq7Raw = -1;
    mq7Voltage = NAN;
    mq7Health = "warning";
    mq7Fault = "sensor_unavailable";
    adsHealth = "warning";
    mq7ZeroReadings = 0;
    mq7RailReadings = 0;
    mq7IdenticalReadings = 0;
    hasPreviousMq7Raw = false;
    return;
  }

  mq7Raw = raw;
  mq7Voltage = raw * 0.000125f;
  if (!isfinite(mq7Voltage) || mq7Voltage < 0 || mq7Voltage > ADS1115_FULL_SCALE_VOLTS) {
    mq7Voltage = NAN;
    mq7Health = "warning";
    mq7Fault = "invalid_reading";
    mq7IdenticalReadings = 0;
    hasPreviousMq7Raw = false;
    return;
  }
  updateMQHealth(
    mq7Raw,
    mq7ZeroReadings,
    mq7RailReadings,
    mq7IdenticalReadings,
    previousMq7Raw,
    hasPreviousMq7Raw,
    mq7Health,
    mq7Fault
  );
}

void readSensors() {
  const unsigned long now = millis();
  updateADSAvailability(now);
  readMQ9Sensor();
  readMQ7Sensor();

  // DHT22 temperature and humidity
  temperature = dht.readTemperature();
  humidity = dht.readHumidity();
  const bool validTemperature = isfinite(temperature) && temperature >= -40 && temperature <= 80;
  const bool validHumidity = isfinite(humidity) && humidity >= 0 && humidity <= 100;
  if (!validTemperature) temperature = NAN;
  if (!validHumidity) humidity = NAN;
  updateDhtHealth(validTemperature, temperatureConsecutiveFailures, temperatureHealth, temperatureFault);
  updateDhtHealth(validHumidity, humidityConsecutiveFailures, humidityHealth, humidityFault);

  // Serial Monitor output
  Serial.println();
  Serial.println("========== AIR QUALITY DATA ==========");
  Serial.print("MQ-9 Raw Value: ");
  if (mq9Raw >= 0) Serial.println(mq9Raw);
  else Serial.println("Unavailable");
  Serial.print("MQ-9 Voltage: ");
  if (isfinite(mq9Voltage)) {
    Serial.print(mq9Voltage, 3);
    Serial.println(" V");
  } else {
    Serial.println("Unavailable");
  }
  Serial.print("MQ-7 Raw Value: ");
  if (mq7Raw >= 0) Serial.println(mq7Raw);
  else Serial.println("Unavailable");
  Serial.print("MQ-7 Voltage: ");
  if (isfinite(mq7Voltage)) {
    Serial.print(mq7Voltage, 3);
    Serial.println(" V");
  } else {
    Serial.println("Unavailable");
  }
  if (isfinite(temperature)) {
    Serial.print("Temperature: ");
    Serial.print(temperature, 1);
    Serial.println(" C");
  } else {
    Serial.println("Temperature: ERROR");
  }
  if (isfinite(humidity)) {
    Serial.print("Humidity: ");
    Serial.print(humidity, 1);
    Serial.println(" %");
  } else {
    Serial.println("Humidity: ERROR");
  }
  Serial.println("======================================");
  Serial.print("Sensor health: ADS1115=");
  Serial.print(adsHealth);
  Serial.print(" DHT22 temperature=");
  Serial.print(temperatureHealth);
  Serial.print(" humidity=");
  Serial.print(humidityHealth);
  Serial.print(" MQ-7=");
  Serial.print(mq7Health);
  Serial.print(" MQ-9=");
  Serial.println(mq9Health);
}

// ==================================================
// SENSOR UPLOAD
// ==================================================

bool hasValidSensorReading() {
  return mq9Raw >= 0 || mq7Raw >= 0 || isfinite(temperature) || isfinite(humidity);
}

bool isSystemClockReady() {

  static bool timeSyncStarted = false;

  if (!timeSyncStarted) {
    configTime(0, 0, "pool.ntp.org", "time.nist.gov");
    timeSyncStarted = true;
  }

  return time(nullptr) >= 1609459200;
}

bool postSensorPayload(
  WiFiClient& client,
  const String& apiUrl,
  const char* payload,
  size_t payloadLength
) {

  HTTPClient http;
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.setReuse(false);

  printRuntimeDiagnostics("HTTP_BEGIN");
  if (!http.begin(client, apiUrl)) {
    Serial.println("Sensor upload failed: could not initialize HTTP client.");
    http.end();
    printRuntimeDiagnostics("HTTP_BEGIN_FAILED");
    return false;
  }

  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-ID", MODULE_ID);
  http.addHeader("X-Device-Secret", SMARTAIR_DEVICE_SECRET);

  const unsigned long requestStartedAt = millis();
  printRuntimeDiagnostics("HTTP_POST_START");
  const int responseCode = http.POST(
    reinterpret_cast<const uint8_t*>(payload),
    payloadLength
  );
  if (responseCode >= 400) {
    const String responseBody = http.getString();
    const size_t bodyLength = responseBody.length();
    const size_t loggedLength = bodyLength < MAX_HTTP_ERROR_BODY_LOG_BYTES
      ? bodyLength
      : MAX_HTTP_ERROR_BODY_LOG_BYTES;
    Serial.print("HTTP error response body (max 192 bytes): ");
    for (size_t index = 0; index < loggedLength; index++) {
      const uint8_t character = (uint8_t)responseBody[index];
      if (character >= 0x20 && character <= 0x7e) Serial.write(character);
      else Serial.write('?');
    }
    if (bodyLength > loggedLength) Serial.print("...");
    Serial.println();
  }

  if (responseCode > 0) {
    Serial.print("Sensor upload HTTP response: ");
    Serial.println(responseCode);
    if (responseCode == 202) {
      Serial.println("Sensor diagnostics accepted; no valid measurement was stored.");
    } else {
      Serial.println(responseCode >= 200 && responseCode < 300
        ? "Sensor upload succeeded."
        : "Sensor upload rejected by server.");
    }
  } else {
    Serial.print("Sensor upload failed: ");
    Serial.println(http.errorToString(responseCode));
  }

  http.end();
  Serial.print("HTTP_POST_COMPLETE code=");
  Serial.print(responseCode);
  Serial.print(" duration_ms=");
  Serial.println(millis() - requestStartedAt);
  printRuntimeDiagnostics("HTTP_POST_END");
  return responseCode >= 200 && responseCode < 300;
}

const char* getStabilizationStatus(unsigned long startedAt, unsigned long durationMs) {
  if (durationMs == 0 || startedAt == 0) return "unknown";
  return millis() - startedAt < durationMs ? "stabilizing" : "ready";
}

bool escapeJsonString(const char* input, char* output, size_t outputSize) {
  if (!input || outputSize == 0) return false;
  size_t used = 0;
  for (const unsigned char* cursor = (const unsigned char*)input; *cursor; cursor++) {
    const char* escaped = nullptr;
    char encoded[7];
    if (*cursor == '"' || *cursor == '\\') {
      encoded[0] = '\\';
      encoded[1] = (char)*cursor;
      encoded[2] = '\0';
      escaped = encoded;
    } else if (*cursor < 0x20) {
      snprintf(encoded, sizeof(encoded), "\\u%04x", *cursor);
      escaped = encoded;
    } else {
      encoded[0] = (char)*cursor;
      encoded[1] = '\0';
      escaped = encoded;
    }

    const size_t length = strlen(escaped);
    if (used + length >= outputSize) return false;
    memcpy(output + used, escaped, length);
    used += length;
  }
  output[used] = '\0';
  return true;
}

bool appendJsonCharacter(char* output, size_t capacity, size_t& length, char value) {
  if (!output || capacity == 0 || length >= capacity - 1) return false;
  output[length++] = value;
  output[length] = '\0';
  return true;
}

bool appendJsonText(char* output, size_t capacity, size_t& length, const char* text) {
  if (!output || !text || capacity == 0 || length >= capacity) return false;
  const size_t textLength = strlen(text);
  if (textLength >= capacity - length) return false;
  memcpy(output + length, text, textLength + 1);
  length += textLength;
  return true;
}

bool appendJsonUnsigned(char* output, size_t capacity, size_t& length, uint64_t value) {
  char reversed[20];
  size_t digits = 0;
  do {
    if (digits >= sizeof(reversed)) return false;
    reversed[digits++] = (char)('0' + value % 10);
    value /= 10;
  } while (value > 0);

  if (!output || capacity == 0 || length >= capacity || digits >= capacity - length) {
    return false;
  }
  while (digits > 0) output[length++] = reversed[--digits];
  output[length] = '\0';
  return true;
}

class JsonBufferWriter {
public:
  JsonBufferWriter(char* output, size_t capacity)
    : output_(output), capacity_(capacity), length_(0) {
    if (output_ && capacity_ > 0) output_[0] = '\0';
  }

  bool append(const char* text) {
    return appendJsonText(output_, capacity_, length_, text);
  }

  bool appendCharacter(char value) {
    return appendJsonCharacter(output_, capacity_, length_, value);
  }

  bool appendUnsigned(uint64_t value) {
    return appendJsonUnsigned(output_, capacity_, length_, value);
  }

  size_t length() const {
    return length_;
  }

private:
  char* output_;
  size_t capacity_;
  size_t length_;
};

bool formatJsonFloat(char* output, size_t outputSize, float value, uint8_t precision);

bool calibrationIsConfigured(const GasCalibrationConfig& calibration) {
  if (
    !calibration.configured
    || !calibration.calibratedAt
    || !calibration.method
    || !calibration.referenceGas
    || !calibration.parametersJson
    || !isfinite(calibration.referencePpm)
    || calibration.referencePpm <= 0
    || !isfinite(calibration.referenceTemperatureC)
    || calibration.referenceTemperatureC < -40
    || calibration.referenceTemperatureC > 80
    || !isfinite(calibration.referenceHumidityPercent)
    || calibration.referenceHumidityPercent < 0
    || calibration.referenceHumidityPercent > 100
  ) {
    return false;
  }

  const char* first = calibration.parametersJson;
  while (*first == ' ' || *first == '\t' || *first == '\r' || *first == '\n') first++;
  const char* last = calibration.parametersJson + strlen(calibration.parametersJson);
  while (last > first && (last[-1] == ' ' || last[-1] == '\t' || last[-1] == '\r' || last[-1] == '\n')) last--;
  return *first == '{' && last > first && last[-1] == '}';
}

bool formatCalibrationJson(
  const GasCalibrationConfig& calibration,
  char* output,
  size_t outputSize
) {
  if (!output || outputSize == 0) return false;

  if (!calibrationIsConfigured(calibration)) {
    size_t length = 0;
    return appendJsonText(
      output,
      outputSize,
      length,
      "{\"status\":\"required\",\"calibratedAt\":null,\"method\":null,"
      "\"referenceCondition\":null,\"parameters\":null}"
    );
  }

  char calibratedAt[96];
  char method[128];
  char referenceGas[96];
  char concentrationPpm[24];
  char referenceTemperatureC[24];
  char referenceHumidityPercent[24];
  if (
    !escapeJsonString(calibration.calibratedAt, calibratedAt, sizeof(calibratedAt))
    || !escapeJsonString(calibration.method, method, sizeof(method))
    || !escapeJsonString(calibration.referenceGas, referenceGas, sizeof(referenceGas))
  ) {
    return false;
  }
  if (
    !formatJsonFloat(concentrationPpm, sizeof(concentrationPpm), calibration.referencePpm, 4)
    || !formatJsonFloat(referenceTemperatureC, sizeof(referenceTemperatureC), calibration.referenceTemperatureC, 2)
    || !formatJsonFloat(referenceHumidityPercent, sizeof(referenceHumidityPercent), calibration.referenceHumidityPercent, 2)
  ) {
    return false;
  }

  const int length = snprintf(
    output,
    outputSize,
    "{\"status\":\"calibrated\",\"calibratedAt\":\"%s\",\"method\":\"%s\","
    "\"referenceCondition\":{\"gas\":\"%s\",\"concentrationPpm\":%s,"
    "\"temperatureC\":%s,\"humidityPercent\":%s},\"parameters\":%s}",
    calibratedAt,
    method,
    referenceGas,
    concentrationPpm,
    referenceTemperatureC,
    referenceHumidityPercent,
    calibration.parametersJson
  );
  return length > 0 && length < (int)outputSize;
}

bool formatJsonFloat(char* output, size_t outputSize, float value, uint8_t precision) {
  if (!output || outputSize == 0) return false;

  if (!isfinite(value)) {
    size_t length = 0;
    return appendJsonText(output, outputSize, length, "null");
  }
  if (precision > 6) return false;

  uint64_t scale = 1;
  for (uint8_t index = 0; index < precision; index++) scale *= 10;

  const double scaled = fabs((double)value) * (double)scale + 0.5;
  if (!isfinite(scaled) || scaled >= 18446744073709551616.0) return false;
  const uint64_t rounded = (uint64_t)scaled;
  const uint64_t integerPart = rounded / scale;
  uint64_t fractionalPart = rounded % scale;

  JsonBufferWriter writer(output, outputSize);
  if (signbit(value) && !writer.appendCharacter('-')) return false;
  if (!writer.appendUnsigned(integerPart)) return false;
  if (precision == 0) return true;
  if (!writer.appendCharacter('.')) return false;

  uint64_t place = scale / 10;
  for (uint8_t index = 0; index < precision; index++) {
    const char digit = (char)('0' + fractionalPart / place);
    fractionalPart %= place;
    if (!writer.appendCharacter(digit)) return false;
    place /= 10;
  }
  return true;
}

bool formatJsonRaw(char* output, size_t outputSize, int16_t value) {
  if (!output || outputSize == 0) return false;
  if (value < 0) {
    size_t length = 0;
    return appendJsonText(output, outputSize, length, "null");
  }
  size_t length = 0;
  return appendJsonUnsigned(output, outputSize, length, (uint16_t)value);
}

bool buildSensorPayload(SensorUploadBuffers& buffers, size_t& payloadLength) {
  if (
    !formatJsonRaw(buffers.mq9RawText, sizeof(buffers.mq9RawText), mq9Raw)
    || !formatJsonRaw(buffers.mq7RawText, sizeof(buffers.mq7RawText), mq7Raw)
    || !formatJsonFloat(buffers.mq9VoltageText, sizeof(buffers.mq9VoltageText), mq9Voltage, 6)
    || !formatJsonFloat(buffers.mq7VoltageText, sizeof(buffers.mq7VoltageText), mq7Voltage, 6)
    || !formatJsonFloat(buffers.temperatureText, sizeof(buffers.temperatureText), temperature, 1)
    || !formatJsonFloat(buffers.humidityText, sizeof(buffers.humidityText), humidity, 1)
  ) {
    return false;
  }

  if (
    !formatCalibrationJson(MQ7_CALIBRATION, buffers.mq7Calibration, sizeof(buffers.mq7Calibration))
    || !formatCalibrationJson(MQ9_CALIBRATION, buffers.mq9Calibration, sizeof(buffers.mq9Calibration))
  ) {
    return false;
  }

  JsonBufferWriter writer(buffers.payload, sizeof(buffers.payload));
  if (
    !writer.append("{\"deviceId\":\"")
    || !writer.append(MODULE_ID)
    || !writer.append("\",\"mq9Raw\":")
    || !writer.append(buffers.mq9RawText)
    || !writer.append(",\"mq9Voltage\":")
    || !writer.append(buffers.mq9VoltageText)
    || !writer.append(",\"mq7Raw\":")
    || !writer.append(buffers.mq7RawText)
    || !writer.append(",\"mq7Voltage\":")
    || !writer.append(buffers.mq7VoltageText)
    || !writer.append(",\"temperature\":")
    || !writer.append(buffers.temperatureText)
    || !writer.append(",\"humidity\":")
    || !writer.append(buffers.humidityText)
    || !writer.append(",\"diagnostics\":{\"uptimeMs\":")
    || !writer.appendUnsigned(millis() - deviceStartedAt)
    || !writer.append(",\"sensorOperatingMs\":{\"dht22\":")
    || !writer.appendUnsigned(millis() - dhtStartedAt)
    || !writer.append(",\"mq7\":")
    || !writer.appendUnsigned(mq7StartedAt == 0 ? 0UL : millis() - mq7StartedAt)
    || !writer.append(",\"mq9\":")
    || !writer.appendUnsigned(mq9StartedAt == 0 ? 0UL : millis() - mq9StartedAt)
    || !writer.append("},\"health\":{\"temperature\":\"")
    || !writer.append(temperatureHealth)
    || !writer.append("\",\"humidity\":\"")
    || !writer.append(humidityHealth)
    || !writer.append("\",\"mq7\":\"")
    || !writer.append(mq7Health)
    || !writer.append("\",\"mq9\":\"")
    || !writer.append(mq9Health)
    || !writer.append("\",\"ads1115\":\"")
    || !writer.append(adsHealth)
    || !writer.append("\"},\"faults\":{\"temperature\":\"")
    || !writer.append(temperatureFault)
    || !writer.append("\",\"humidity\":\"")
    || !writer.append(humidityFault)
    || !writer.append("\",\"mq7\":\"")
    || !writer.append(mq7Fault)
    || !writer.append("\",\"mq9\":\"")
    || !writer.append(mq9Fault)
    || !writer.append("\",\"ads1115\":\"")
    || !writer.append(adsFault)
    || !writer.append("\"},\"stabilization\":{\"mq7\":\"")
    || !writer.append(getStabilizationStatus(mq7StartedAt, SMARTAIR_MQ7_STABILIZATION_MS))
    || !writer.append("\",\"mq9\":\"")
    || !writer.append(getStabilizationStatus(mq9StartedAt, SMARTAIR_MQ9_STABILIZATION_MS))
    || !writer.append("\"},\"calibration\":{\"mq7\":")
    || !writer.append(buffers.mq7Calibration)
    || !writer.append(",\"mq9\":")
    || !writer.append(buffers.mq9Calibration)
    || !writer.append("}}}")
  ) {
    return false;
  }

  payloadLength = writer.length();
  return payloadLength > 0 && payloadLength < sizeof(buffers.payload);
}

bool uploadSensorReading() {
  if (sensorUploadInProgress) {
    Serial.println("Sensor upload skipped: another upload is already in progress.");
    return false;
  }

  struct UploadLock {
    explicit UploadLock() { sensorUploadInProgress = true; }
    ~UploadLock() { sensorUploadInProgress = false; }
  } uploadLock;

  printRuntimeDiagnostics("UPLOAD_START");

  if (strlen(SMARTAIR_DEVICE_SECRET) == 0) {
    Serial.println("Sensor upload skipped: configure the device secret in device_secrets.h.");
    return false;
  }

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("Sensor upload skipped: Wi-Fi is not connected.");
    return false;
  }

  size_t payloadLength = 0;
  if (!buildSensorPayload(sensorUploadBuffers, payloadLength)) {
    Serial.println("Sensor upload skipped: could not format the JSON payload.");
    return false;
  }

  if (!hasValidSensorReading()) {
    Serial.println("No valid measurements are available; uploading sensor diagnostics only.");
  }

  const bool usesHttps = strncmp(SMARTAIR_API_URL, "https://", 8) == 0;
  if (!usesHttps && strncmp(SMARTAIR_API_URL, "http://", 7) != 0) {
    Serial.println("Sensor upload skipped: API URL must use HTTP or HTTPS.");
    return false;
  }

  if (usesHttps) {
    if (strlen(SMARTAIR_ROOT_CA) == 0) {
      Serial.println("Sensor upload skipped: HTTPS requires a configured root CA.");
      return false;
    }

    if (!isSystemClockReady()) {
      Serial.println("Sensor upload skipped: waiting for system time before TLS validation.");
      return false;
    }

  }

  static const String apiUrl(SMARTAIR_API_URL);
  if (usesHttps) {
    static BearSSL::X509List trustAnchors(SMARTAIR_ROOT_CA);
    BearSSL::WiFiClientSecure secureClient;
    secureClient.setTrustAnchors(&trustAnchors);
    return postSensorPayload(
      secureClient,
      apiUrl,
      sensorUploadBuffers.payload,
      payloadLength
    );
  }

  WiFiClient client;
  return postSensorPayload(
    client,
    apiUrl,
    sensorUploadBuffers.payload,
    payloadLength
  );
}

// ==================================================
// COMMON HEADER
// ==================================================

void drawHeader(const char* title, const char* page) {

  display.setTextSize(1);

  display.setCursor(0, 0);
  display.println("AIR QUALITY MONITOR");

  display.drawLine(0, 11, 128, 11, SSD1306_WHITE);

  display.setCursor(0, 54);
  display.print(title);

  display.setCursor(105, 54);
  display.print(page);
}

// ==================================================
// SCREEN 1 - MQ-9
// ==================================================

void showMQ9Screen() {

  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);

  const char* header = !adsAvailable
    ? "ADC FAULT"
    : strcmp(getStabilizationStatus(mq9StartedAt, SMARTAIR_MQ9_STABILIZATION_MS), "stabilizing") == 0
      ? "WARMING UP"
      : calibrationIsConfigured(MQ9_CALIBRATION) ? "CALIBRATED" : "CAL REQUIRED";
  drawHeader(header, "01/03");

  display.setTextSize(1);
  display.setCursor(0, 17);
  display.println("MQ-9");

  display.setTextSize(2);
  display.setCursor(0, 27);

  if (isfinite(mq9Voltage)) {
    display.print(mq9Voltage, 3);
    display.print(" V");
  } else {
    display.print("N/A");
  }

  display.setTextSize(1);
  display.setCursor(0, 46);

  display.print("ADC RAW: ");
  if (mq9Raw >= 0) display.print(mq9Raw);
  else display.print("Unavailable");

  display.display();
}

// ==================================================
// SCREEN 2 - MQ-7
// ==================================================

void showMQ7Screen() {

  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);

  const char* header = !adsAvailable
    ? "ADC FAULT"
    : strcmp(getStabilizationStatus(mq7StartedAt, SMARTAIR_MQ7_STABILIZATION_MS), "stabilizing") == 0
      ? "WARMING UP"
      : calibrationIsConfigured(MQ7_CALIBRATION) ? "CALIBRATED" : "CAL REQUIRED";
  drawHeader(header, "02/03");

  display.setTextSize(1);
  display.setCursor(0, 17);
  display.println("MQ-7");

  display.setTextSize(2);
  display.setCursor(0, 27);

  if (isfinite(mq7Voltage)) {
    display.print(mq7Voltage, 3);
    display.print(" V");
  } else {
    display.print("N/A");
  }

  display.setTextSize(1);
  display.setCursor(0, 46);

  display.print("ADC RAW: ");
  if (mq7Raw >= 0) display.print(mq7Raw);
  else display.print("Unavailable");

  display.display();
}

// ==================================================
// SCREEN 3 - TEMPERATURE AND HUMIDITY
// ==================================================

void showEnvironmentScreen() {

  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);

  display.setTextSize(1);
  display.setCursor(0, 0);
  display.println("AIR QUALITY MONITOR");

  display.drawLine(0, 11, 128, 11, SSD1306_WHITE);

  display.setCursor(0, 16);
  display.println("TEMPERATURE");

  display.setCursor(0, 27);
  display.setTextSize(2);

  if (isfinite(temperature)) {

    display.print(temperature, 1);
    display.print(" C");

  } else {

    display.print("ERROR");
  }

  display.drawLine(0, 49, 128, 49, SSD1306_WHITE);

  display.setCursor(0, 54);
  display.setTextSize(1);

  display.print("HUMIDITY: ");

  if (isfinite(humidity)) {

    display.print(humidity, 1);
    display.print("%");

  } else {

    display.print("ERROR");
  }

  display.display();
}

// ==================================================
// DISPLAY CURRENT SCREEN
// ==================================================

void updateDisplay() {

  if (currentScreen == 0) {

    showMQ9Screen();

  } else if (currentScreen == 1) {

    showMQ7Screen();

  } else if (currentScreen == 2) {

    showEnvironmentScreen();
  }
}

// ==================================================
// SETUP
// ==================================================

void setup() {

  deviceStartedAt = millis();
  Serial.begin(115200);
  Serial.println();
  Serial.print("Reset reason: ");
  Serial.println(ESP.getResetReason());
  Serial.print("Reset info: ");
  Serial.println(ESP.getResetInfo());
  printRuntimeDiagnostics("BOOT");

  // Initialize I2C
  Wire.begin(D2, D1);

  // Initialize OLED
  if (!display.begin(SSD1306_SWITCHCAPVCC, 0x3C)) {

    Serial.println("OLED NOT DETECTED!");

    while (1);
  }

  showWelcomeScreen();

  // Initialize ADS1115 without blocking DHT22 readings or uploads if it is absent.
  adsAvailable = initializeADS1115();
  lastAdsRetryAttempt = millis();
  if (adsAvailable) {
    mq7StartedAt = millis();
    mq9StartedAt = millis();
    adsHealth = "healthy";
    adsFault = "none";
  } else {
    recordAdsFailure();
    display.clearDisplay();
    display.setTextSize(1);
    display.setCursor(0, 20);
    display.println("ADS1115 UNAVAILABLE");
    display.println("Retrying in background");
    display.display();
    Serial.println("ADS1115 NOT DETECTED; continuing with partial sensor readings.");
  }

  // Initialize DHT22
  dht.begin();
  dhtStartedAt = millis();

  delay(2500);

  // Connect to Wi-Fi
  if (!connectWiFi()) {

    Serial.println("Restarting device...");

    delay(3000);
    ESP.restart();
  }

  // Initial sensor reading
  readSensors();

  currentScreen = 0;

  lastScreenChange = millis();
  lastSensorRead = millis();
  lastUploadAttempt = millis();
  lastWiFiReconnectAttempt = millis();

  updateDisplay();

  Serial.println();
  Serial.println("SMARTAIR MODULE READY!");
}

// ==================================================
// MAIN LOOP
// ==================================================

void loop() {

  unsigned long now = millis();

  // Read sensors every 2.5 seconds
  if (now - lastSensorRead >= SENSOR_INTERVAL) {

    lastSensorRead = now;

    readSensors();

    updateDisplay();
  }

  // Change screen every 5 seconds
  if (now - lastScreenChange >= SCREEN_INTERVAL) {

    lastScreenChange = now;

    currentScreen++;

    if (currentScreen > 2) {
      currentScreen = 0;
    }

    updateDisplay();
  }

  maintainWiFiConnection(now);

  if (now - lastUploadAttempt >= UPLOAD_INTERVAL) {
    lastUploadAttempt = now;
    uploadSensorReading();
  }
}

/**
 * INTENZA Color — Native Offline 16-bit RAW Decoder (LibRaw 0.21.5 + OpenMP)
 *
 * Self-contained helper binary bundled with INTENZA Color (zero external DLLs).
 * Supports CR2, CR3, NEF, ARW, DNG, RAF, ORF, RW2, PEF, SRW, etc. via LibRaw.
 *
 * Usage:
 *   intenza_raw_decoder probe <inputRawPath> [--thumb-out <path>]
 *   intenza_raw_decoder develop <inputRawPath> --out <binPath>
 *     [--half | --full]
 *     [--wb camera|auto|daylight|custom]
 *     [--wb-temp <-100..100>] [--wb-tint <-100..100>]
 *     [--exp <-3.0..3.0>]
 *     [--highlight <0..9>]
 *     [--demosaic linear|ppg|ahd|dht|aahd|dcb]
 *     [--color-matrix <0|1|3>]
 *     [--output-space srgb|adobe_rgb|wide|prophoto|raw]
 *     [--gamma srgb|linear]
 *     [--denoise <0..1000>]
 *     [--bps <16|8>]
 *     [--auto-bright]
 */
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <libraw/libraw.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#endif

static std::string jsonEscape(const std::string& s) {
  std::ostringstream o;
  for (unsigned char c : s) {
    switch (c) {
      case '"':  o << "\\\""; break;
      case '\\': o << "\\\\"; break;
      case '\b': o << "\\b";  break;
      case '\f': o << "\\f";  break;
      case '\n': o << "\\n";  break;
      case '\r': o << "\\r";  break;
      case '\t': o << "\\t";  break;
      default:
        if (c < 0x20) {
          o << "\\u" << std::hex << std::setw(4) << std::setfill('0') << int(c) << std::dec;
        } else {
          o << char(c);
        }
    }
  }
  return o.str();
}

static std::string trimStr(const char* raw, size_t maxLen = 256) {
  if (!raw) return "";
  size_t len = strnlen(raw, maxLen);
  std::string s(raw, len);
  while (!s.empty() && (s.back() == ' ' || s.back() == '\0' || s.back() == '\r' || s.back() == '\n')) {
    s.pop_back();
  }
  size_t start = 0;
  while (start < s.size() && s[start] == ' ') start++;
  return s.substr(start);
}

#ifdef _WIN32
static std::string wideToUtf8(const wchar_t* w) {
  if (!w || !*w) return "";
  int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
  if (n <= 1) return "";
  std::string out(n - 1, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w, -1, out.data(), n, nullptr, nullptr);
  return out;
}

static std::wstring utf8ToWide(const std::string& s) {
  if (s.empty()) return L"";
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, nullptr, 0);
  if (n <= 1) return L"";
  std::wstring out(n - 1, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, out.data(), n);
  return out;
}
#endif

static int openRawFile(LibRaw& processor, const std::string& utf8Path) {
#ifdef _WIN32
  std::wstring wp = utf8ToWide(utf8Path);
  return processor.open_file(wp.c_str());
#else
  return processor.open_file(utf8Path.c_str());
#endif
}

static int estimateSensorBitDepth(const LibRaw& lr) {
  unsigned maxVal = lr.imgdata.color.maximum;
  if (maxVal == 0) maxVal = lr.imgdata.color.linear_max[0];
  if (maxVal > 16383) return 16;
  if (maxVal > 4095) return 14;
  if (maxVal > 1023) return 12;
  if (maxVal > 255) return 10;
  return 14;
}

static void emitMetadataFields(std::ostringstream& os, const LibRaw& lr) {
  const auto& id = lr.imgdata.idata;
  const auto& sz = lr.imgdata.sizes;
  const auto& ot = lr.imgdata.other;
  const auto& cl = lr.imgdata.color;
  const auto& ln = lr.imgdata.lens;

  std::string make = trimStr(id.make, sizeof(id.make));
  std::string model = trimStr(id.model, sizeof(id.model));
  std::string lens = trimStr(ln.Lens, sizeof(ln.Lens));
  if (lens.empty()) lens = trimStr(ln.makernotes.Lens, sizeof(ln.makernotes.Lens));
  std::string cdesc = trimStr(id.cdesc, sizeof(id.cdesc));

  bool isXTrans = (id.filters == 9);
  bool isDng = (id.dng_version != 0);
  int bitDepth = estimateSensorBitDepth(lr);

  // Respect EXIF flip for final oriented dimensions
  int outW = sz.iwidth > 0 ? sz.iwidth : sz.width;
  int outH = sz.iheight > 0 ? sz.iheight : sz.height;
  if (sz.flip == 5 || sz.flip == 6) {
    std::swap(outW, outH);
  }

  os << "\"librawVersion\":\"" << jsonEscape(LibRaw::version()) << "\","
     << "\"cameraMake\":\"" << jsonEscape(make) << "\","
     << "\"cameraModel\":\"" << jsonEscape(model) << "\","
     << "\"lensModel\":\"" << jsonEscape(lens) << "\","
     << "\"iso\":" << std::fixed << std::setprecision(0) << ot.iso_speed << ","
     << "\"shutterSec\":" << std::setprecision(6) << ot.shutter << ","
     << "\"aperture\":" << std::setprecision(2) << ot.aperture << ","
     << "\"focalLengthMm\":" << std::setprecision(1) << ot.focal_len << ","
     << "\"timestamp\":" << static_cast<long long>(ot.timestamp) << ","
     << "\"width\":" << outW << ","
     << "\"height\":" << outH << ","
     << "\"rawWidth\":" << sz.raw_width << ","
     << "\"rawHeight\":" << sz.raw_height << ","
     << "\"flip\":" << sz.flip << ","
     << "\"colors\":" << id.colors << ","
     << "\"cdesc\":\"" << jsonEscape(cdesc) << "\","
     << "\"isXTrans\":" << (isXTrans ? "true" : "false") << ","
     << "\"isDng\":" << (isDng ? "true" : "false") << ","
     << "\"bitDepth\":" << bitDepth << ","
     << "\"blackLevel\":" << cl.black << ","
     << "\"whiteLevel\":" << cl.maximum << ","
     << "\"camMul\":[" << std::setprecision(4)
     << cl.cam_mul[0] << "," << cl.cam_mul[1] << "," << cl.cam_mul[2] << "," << cl.cam_mul[3] << "],"
     << "\"preMul\":["
     << cl.pre_mul[0] << "," << cl.pre_mul[1] << "," << cl.pre_mul[2] << "," << cl.pre_mul[3] << "]";
}

static int runProbe(const std::string& inputPath, const std::string& thumbOut) {
  auto t0 = std::chrono::steady_clock::now();
  LibRaw lr;
  int rc = openRawFile(lr, inputPath);
  if (rc != LIBRAW_SUCCESS) {
    std::cout << "{\"ok\":false,\"error\":\"" << jsonEscape(libraw_strerror(rc)) << "\"}\n";
    return 1;
  }

  std::string thumbFormat = "none";
  std::string savedThumbPath = "";

  if (!thumbOut.empty()) {
    int trc = lr.unpack_thumb();
    if (trc == LIBRAW_SUCCESS) {
      int err = 0;
      libraw_processed_image_t* thumb = lr.dcraw_make_mem_thumb(&err);
      if (thumb && err == LIBRAW_SUCCESS && thumb->data_size > 0) {
        if (thumb->type == LIBRAW_IMAGE_JPEG) {
          thumbFormat = "jpeg";
#ifdef _WIN32
          std::ofstream f(utf8ToWide(thumbOut), std::ios::binary);
#else
          std::ofstream f(thumbOut, std::ios::binary);
#endif
          if (f.good()) {
            f.write(reinterpret_cast<const char*>(thumb->data), thumb->data_size);
            savedThumbPath = thumbOut;
          }
        } else if (thumb->type == LIBRAW_IMAGE_BITMAP) {
          thumbFormat = "bitmap";
#ifdef _WIN32
          std::ofstream f(utf8ToWide(thumbOut), std::ios::binary);
#else
          std::ofstream f(thumbOut, std::ios::binary);
#endif
          if (f.good()) {
            // Write standard binary PPM P6
            std::ostringstream hdr;
            hdr << "P6\n" << thumb->width << " " << thumb->height << "\n255\n";
            std::string hStr = hdr.str();
            f.write(hStr.data(), hStr.size());
            f.write(reinterpret_cast<const char*>(thumb->data), thumb->data_size);
            savedThumbPath = thumbOut;
          }
        }
        LibRaw::dcraw_clear_mem(thumb);
      }
    }
  }

  auto t1 = std::chrono::steady_clock::now();
  long long ms = std::chrono::duration_cast<std::chrono::milliseconds>(t1 - t0).count();

  std::ostringstream os;
  os << "{\"ok\":true,";
  emitMetadataFields(os, lr);
  os << ",\"thumbFormat\":\"" << thumbFormat << "\","
     << "\"thumbPath\":\"" << jsonEscape(savedThumbPath) << "\","
     << "\"probeMs\":" << ms << "}\n";
  std::cout << os.str();
  lr.recycle();
  return 0;
}

static int runDevelop(const std::vector<std::string>& args) {
  if (args.size() < 2) {
    std::cout << "{\"ok\":false,\"error\":\"Missing input file path\"}\n";
    return 1;
  }
  const std::string inputPath = args[1];
  std::string outPath;
  bool halfSize = false;
  std::string wbMode = "camera";
  double wbTemp = 0.0;
  double wbTint = 0.0;
  double expEv = 0.0;
  int highlightMode = 2; // 0=clip, 1=unclip, 2=blend, 3..9=rebuild
  std::string demosaic = "dht";
  int colorMatrix = 1;
  std::string outputSpace = "srgb";
  std::string gammaMode = "srgb";
  float denoiseThr = 0.0f;
  int bps = 16;
  bool autoBright = false;

  for (size_t i = 2; i < args.size(); i++) {
    const std::string& a = args[i];
    auto nextVal = [&]() -> std::string {
      return (i + 1 < args.size()) ? args[++i] : "";
    };
    if (a == "--out") outPath = nextVal();
    else if (a == "--half") halfSize = true;
    else if (a == "--full") halfSize = false;
    else if (a == "--wb") wbMode = nextVal();
    else if (a == "--wb-temp") wbTemp = std::stod(nextVal());
    else if (a == "--wb-tint") wbTint = std::stod(nextVal());
    else if (a == "--exp") expEv = std::stod(nextVal());
    else if (a == "--highlight") highlightMode = std::stoi(nextVal());
    else if (a == "--demosaic") demosaic = nextVal();
    else if (a == "--color-matrix") colorMatrix = std::stoi(nextVal());
    else if (a == "--output-space") outputSpace = nextVal();
    else if (a == "--gamma") gammaMode = nextVal();
    else if (a == "--denoise") denoiseThr = std::stof(nextVal());
    else if (a == "--bps") bps = std::stoi(nextVal());
    else if (a == "--auto-bright") autoBright = true;
  }

  if (outPath.empty()) {
    std::cout << "{\"ok\":false,\"error\":\"Missing --out binary output path\"}\n";
    return 1;
  }

  auto t0 = std::chrono::steady_clock::now();
  LibRaw lr;
  int rc = openRawFile(lr, inputPath);
  if (rc != LIBRAW_SUCCESS) {
    std::cout << "{\"ok\":false,\"error\":\"open_file failed: " << jsonEscape(libraw_strerror(rc)) << "\"}\n";
    return 1;
  }

  rc = lr.unpack();
  if (rc != LIBRAW_SUCCESS) {
    std::cout << "{\"ok\":false,\"error\":\"unpack failed: " << jsonEscape(libraw_strerror(rc)) << "\"}\n";
    lr.recycle();
    return 1;
  }

  auto& p = lr.imgdata.params;
  p.output_bps = (bps == 8) ? 8 : 16;
  p.half_size = halfSize ? 1 : 0;
  p.no_auto_bright = autoBright ? 0 : 1;
  p.use_camera_matrix = std::max(0, std::min(3, colorMatrix));
  p.highlight = std::max(0, std::min(9, highlightMode));
  p.user_flip = -1; // Respect camera EXIF orientation automatically

  // White balance configuration before demosaicing
  p.use_camera_wb = 0;
  p.use_auto_wb = 0;
  if (wbMode == "auto") {
    p.use_auto_wb = 1;
  } else if (wbMode == "daylight") {
    // Use LibRaw daylight multipliers (pre_mul)
    p.use_camera_wb = 0;
    p.use_auto_wb = 0;
  } else if (wbMode == "custom") {
    // Start from camera WB (or pre_mul fallback) and apply smooth Kelvin/Tint shifts on raw channels
    double rM = lr.imgdata.color.cam_mul[0] > 0 ? lr.imgdata.color.cam_mul[0] : lr.imgdata.color.pre_mul[0];
    double gM = lr.imgdata.color.cam_mul[1] > 0 ? lr.imgdata.color.cam_mul[1] : lr.imgdata.color.pre_mul[1];
    double bM = lr.imgdata.color.cam_mul[2] > 0 ? lr.imgdata.color.cam_mul[2] : lr.imgdata.color.pre_mul[2];
    double g2M = lr.imgdata.color.cam_mul[3] > 0 ? lr.imgdata.color.cam_mul[3] : gM;
    if (rM <= 0 || gM <= 0 || bM <= 0) {
      rM = 2.0; gM = 1.0; bM = 1.5; g2M = 1.0;
    }
    double t = std::max(-1.0, std::min(1.0, wbTemp / 100.0));
    double ti = std::max(-1.0, std::min(1.0, wbTint / 100.0));
    p.user_mul[0] = static_cast<float>(rM * std::pow(2.0, t * 0.65 + ti * 0.18));
    p.user_mul[1] = static_cast<float>(gM * std::pow(2.0, -ti * 0.35));
    p.user_mul[2] = static_cast<float>(bM * std::pow(2.0, -t * 0.65 + ti * 0.18));
    p.user_mul[3] = static_cast<float>(g2M * std::pow(2.0, -ti * 0.35));
  } else {
    p.use_camera_wb = 1;
  }

  // Pre-conversion linear exposure shift in raw sensor domain
  if (std::abs(expEv) > 0.005) {
    double clampedEv = std::max(-3.0, std::min(3.0, expEv));
    p.exp_correc = 1;
    p.exp_shift = static_cast<float>(std::pow(2.0, clampedEv));
    p.exp_preser = 0.5f; // Smooth highlight roll-off preservation when pushing exposure
  }

  // Demosaicing algorithm selection (X-Trans sensors automatically use Markesteijn)
  if (demosaic == "linear") p.user_qual = 0;
  else if (demosaic == "ppg") p.user_qual = 2;
  else if (demosaic == "ahd") p.user_qual = 3;
  else if (demosaic == "dcb") p.user_qual = 4;
  else if (demosaic == "aahd") p.user_qual = 12;
  else p.user_qual = 11; // DHT (default high-detail Bayer)

  // Output color space
  if (outputSpace == "adobe_rgb") p.output_color = 2;
  else if (outputSpace == "wide") p.output_color = 3;
  else if (outputSpace == "prophoto") p.output_color = 4;
  else if (outputSpace == "raw") p.output_color = 0;
  else p.output_color = 1; // sRGB

  // Transfer curve (gamma)
  if (gammaMode == "linear") {
    p.gamm[0] = 1.0;
    p.gamm[1] = 1.0;
  } else if (outputSpace == "adobe_rgb") {
    p.gamm[0] = 256.0 / 563.0; // Exact Adobe RGB (1998) gamma 2.19921875
    p.gamm[1] = 0.0;
  } else {
    p.gamm[0] = 1.0 / 2.4; // Exact IEC 61966-2-1 sRGB
    p.gamm[1] = 12.92;
  }

  // Raw-domain wavelet noise reduction
  if (denoiseThr > 0.5f) {
    p.threshold = std::min(1000.0f, denoiseThr);
  }

  rc = lr.dcraw_process();
  if (rc != LIBRAW_SUCCESS) {
    std::cout << "{\"ok\":false,\"error\":\"dcraw_process failed: " << jsonEscape(libraw_strerror(rc)) << "\"}\n";
    lr.recycle();
    return 1;
  }

  int memErr = 0;
  libraw_processed_image_t* img = lr.dcraw_make_mem_image(&memErr);
  if (!img || memErr != LIBRAW_SUCCESS) {
    std::cout << "{\"ok\":false,\"error\":\"dcraw_make_mem_image failed: " << jsonEscape(libraw_strerror(memErr)) << "\"}\n";
    lr.recycle();
    return 1;
  }

  // Write binary frame: 24-byte header + pixel buffer (little-endian uint16 if 16-bit, uint8 if 8-bit)
  // Header: "INTZRAW1" (8B) | uint32 w | uint32 h | uint32 bps | uint32 colors
#ifdef _WIN32
  std::ofstream out(utf8ToWide(outPath), std::ios::binary);
#else
  std::ofstream out(outPath, std::ios::binary);
#endif
  if (!out.good()) {
    LibRaw::dcraw_clear_mem(img);
    lr.recycle();
    std::cout << "{\"ok\":false,\"error\":\"Could not open output path for writing\"}\n";
    return 1;
  }

  const char magic[8] = {'I', 'N', 'T', 'Z', 'R', 'A', 'W', '1'};
  uint32_t hdr[4] = {
    static_cast<uint32_t>(img->width),
    static_cast<uint32_t>(img->height),
    static_cast<uint32_t>(img->bits),
    static_cast<uint32_t>(img->colors)
  };
  out.write(magic, 8);
  out.write(reinterpret_cast<const char*>(hdr), sizeof(hdr));
  out.write(reinterpret_cast<const char*>(img->data), img->data_size);
  out.close();

  uint32_t outW = img->width;
  uint32_t outH = img->height;
  uint32_t outBits = img->bits;
  uint32_t outColors = img->colors;
  size_t outBytes = 24 + img->data_size;

  LibRaw::dcraw_clear_mem(img);

  auto t1 = std::chrono::steady_clock::now();
  long long ms = std::chrono::duration_cast<std::chrono::milliseconds>(t1 - t0).count();

  std::ostringstream os;
  os << "{\"ok\":true,";
  emitMetadataFields(os, lr);
  os << ",\"outWidth\":" << outW
     << ",\"outHeight\":" << outH
     << ",\"outBps\":" << outBits
     << ",\"outColors\":" << outColors
     << ",\"outBytes\":" << outBytes
     << ",\"outPath\":\"" << jsonEscape(outPath) << "\""
     << ",\"halfSize\":" << (halfSize ? "true" : "false")
     << ",\"decodeMs\":" << ms << "}\n";
  std::cout << os.str();
  lr.recycle();
  return 0;
}

#ifdef _WIN32
int wmain(int argc, wchar_t* argv[]) {
  std::vector<std::string> args;
  args.reserve(argc);
  for (int i = 1; i < argc; i++) {
    args.push_back(wideToUtf8(argv[i]));
  }
#else
int main(int argc, char* argv[]) {
  std::vector<std::string> args;
  args.reserve(argc);
  for (int i = 1; i < argc; i++) {
    args.push_back(argv[i]);
  }
#endif
  if (args.empty()) {
    std::cout << "{\"ok\":true,\"librawVersion\":\"" << jsonEscape(LibRaw::version())
              << "\",\"supportedCameras\":" << LibRaw::cameraCount() << "}\n";
    return 0;
  }

  const std::string& cmd = args[0];
  if (cmd == "version") {
    std::cout << "{\"ok\":true,\"librawVersion\":\"" << jsonEscape(LibRaw::version())
              << "\",\"supportedCameras\":" << LibRaw::cameraCount() << "}\n";
    return 0;
  }
  if (cmd == "probe") {
    if (args.size() < 2) {
      std::cout << "{\"ok\":false,\"error\":\"Missing input file path\"}\n";
      return 1;
    }
    std::string thumbOut;
    for (size_t i = 2; i < args.size(); i++) {
      if (args[i] == "--thumb-out" && i + 1 < args.size()) {
        thumbOut = args[++i];
      }
    }
    return runProbe(args[1], thumbOut);
  }
  if (cmd == "develop") {
    return runDevelop(args);
  }

  std::cout << "{\"ok\":false,\"error\":\"Unknown command: " << jsonEscape(cmd) << "\"}\n";
  return 1;
}

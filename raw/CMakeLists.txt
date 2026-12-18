cmake_minimum_required(VERSION 3.20)
project(intenza_raw_decoder LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(LIBRAW_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/LibRaw")
set(ZLIB_DIR   "${CMAKE_CURRENT_SOURCE_DIR}/third_party/zlib")

if(EXISTS "${LIBRAW_DIR}/libraw/libraw.h" AND EXISTS "${ZLIB_DIR}/zlib.h")
  set(INTENZA_USE_BUNDLED_LIBRAW TRUE)
else()
  set(INTENZA_USE_BUNDLED_LIBRAW FALSE)
endif()

if(INTENZA_USE_BUNDLED_LIBRAW)
# 1. Static zlib (for Deflate-compressed Adobe DNG & metadata)
set(ZLIB_SOURCES
  "${ZLIB_DIR}/adler32.c"
  "${ZLIB_DIR}/compress.c"
  "${ZLIB_DIR}/crc32.c"
  "${ZLIB_DIR}/deflate.c"
  "${ZLIB_DIR}/infback.c"
  "${ZLIB_DIR}/inffast.c"
  "${ZLIB_DIR}/inflate.c"
  "${ZLIB_DIR}/inftrees.c"
  "${ZLIB_DIR}/trees.c"
  "${ZLIB_DIR}/uncompr.c"
  "${ZLIB_DIR}/zutil.c"
)
add_library(zlib_static STATIC ${ZLIB_SOURCES})
target_include_directories(zlib_static PUBLIC "${ZLIB_DIR}")
if(MSVC)
  target_compile_definitions(zlib_static PRIVATE _CRT_SECURE_NO_WARNINGS)
  target_compile_options(zlib_static PRIVATE /O2 /W0 /MT)
endif()

# 2. Static LibRaw 0.21.5 (all official camera decoders: CR2, CR3, NEF, ARW, DNG, RAF, etc.)
set(LIBRAW_SOURCES
  "${LIBRAW_DIR}/src/libraw_datastream.cpp"
  "${LIBRAW_DIR}/src/libraw_c_api.cpp"
  "${LIBRAW_DIR}/src/tables/cameralist.cpp"
  "${LIBRAW_DIR}/src/tables/colorconst.cpp"
  "${LIBRAW_DIR}/src/tables/colordata.cpp"
  "${LIBRAW_DIR}/src/tables/wblists.cpp"
  "${LIBRAW_DIR}/src/decoders/fuji_compressed.cpp"
  "${LIBRAW_DIR}/src/decoders/crx.cpp"
  "${LIBRAW_DIR}/src/decoders/fp_dng.cpp"
  "${LIBRAW_DIR}/src/decoders/decoders_libraw.cpp"
  "${LIBRAW_DIR}/src/decoders/decoders_libraw_dcrdefs.cpp"
  "${LIBRAW_DIR}/src/decoders/decoders_dcraw.cpp"
  "${LIBRAW_DIR}/src/decoders/unpack.cpp"
  "${LIBRAW_DIR}/src/decoders/unpack_thumb.cpp"
  "${LIBRAW_DIR}/src/decoders/canon_600.cpp"
  "${LIBRAW_DIR}/src/decoders/generic.cpp"
  "${LIBRAW_DIR}/src/decoders/kodak_decoders.cpp"
  "${LIBRAW_DIR}/src/decoders/dng.cpp"
  "${LIBRAW_DIR}/src/decoders/smal.cpp"
  "${LIBRAW_DIR}/src/decoders/load_mfbacks.cpp"
  "${LIBRAW_DIR}/src/integration/rawspeed_glue.cpp"
  "${LIBRAW_DIR}/src/integration/dngsdk_glue.cpp"
  "${LIBRAW_DIR}/src/utils/utils_libraw.cpp"
  "${LIBRAW_DIR}/src/utils/init_close_utils.cpp"
  "${LIBRAW_DIR}/src/utils/decoder_info.cpp"
  "${LIBRAW_DIR}/src/utils/open.cpp"
  "${LIBRAW_DIR}/src/utils/phaseone_processing.cpp"
  "${LIBRAW_DIR}/src/utils/thumb_utils.cpp"
  "${LIBRAW_DIR}/src/utils/read_utils.cpp"
  "${LIBRAW_DIR}/src/utils/curves.cpp"
  "${LIBRAW_DIR}/src/utils/utils_dcraw.cpp"
  "${LIBRAW_DIR}/src/write/tiff_writer.cpp"
  "${LIBRAW_DIR}/src/write/file_write.cpp"
  "${LIBRAW_DIR}/src/write/apply_profile.cpp"
  "${LIBRAW_DIR}/src/preprocessing/subtract_black.cpp"
  "${LIBRAW_DIR}/src/preprocessing/raw2image.cpp"
  "${LIBRAW_DIR}/src/preprocessing/ext_preprocess.cpp"
  "${LIBRAW_DIR}/src/postprocessing/postprocessing_utils.cpp"
  "${LIBRAW_DIR}/src/postprocessing/postprocessing_utils_dcrdefs.cpp"
  "${LIBRAW_DIR}/src/postprocessing/postprocessing_aux.cpp"
  "${LIBRAW_DIR}/src/postprocessing/dcraw_process.cpp"
  "${LIBRAW_DIR}/src/postprocessing/mem_image.cpp"
  "${LIBRAW_DIR}/src/postprocessing/aspect_ratio.cpp"
  "${LIBRAW_DIR}/src/x3f/x3f_utils_patched.cpp"
  "${LIBRAW_DIR}/src/x3f/x3f_parse_process.cpp"
  "${LIBRAW_DIR}/src/metadata/sony.cpp"
  "${LIBRAW_DIR}/src/metadata/nikon.cpp"
  "${LIBRAW_DIR}/src/metadata/samsung.cpp"
  "${LIBRAW_DIR}/src/metadata/cr3_parser.cpp"
  "${LIBRAW_DIR}/src/metadata/canon.cpp"
  "${LIBRAW_DIR}/src/metadata/epson.cpp"
  "${LIBRAW_DIR}/src/metadata/olympus.cpp"
  "${LIBRAW_DIR}/src/metadata/leica.cpp"
  "${LIBRAW_DIR}/src/metadata/fuji.cpp"
  "${LIBRAW_DIR}/src/metadata/adobepano.cpp"
  "${LIBRAW_DIR}/src/metadata/pentax.cpp"
  "${LIBRAW_DIR}/src/metadata/p1.cpp"
  "${LIBRAW_DIR}/src/metadata/makernotes.cpp"
  "${LIBRAW_DIR}/src/metadata/exif_gps.cpp"
  "${LIBRAW_DIR}/src/metadata/kodak.cpp"
  "${LIBRAW_DIR}/src/metadata/tiff.cpp"
  "${LIBRAW_DIR}/src/metadata/ciff.cpp"
  "${LIBRAW_DIR}/src/metadata/mediumformat.cpp"
  "${LIBRAW_DIR}/src/metadata/minolta.cpp"
  "${LIBRAW_DIR}/src/metadata/identify_tools.cpp"
  "${LIBRAW_DIR}/src/metadata/hasselblad_model.cpp"
  "${LIBRAW_DIR}/src/metadata/normalize_model.cpp"
  "${LIBRAW_DIR}/src/metadata/identify.cpp"
  "${LIBRAW_DIR}/src/metadata/misc_parsers.cpp"
  "${LIBRAW_DIR}/src/demosaic/misc_demosaic.cpp"
  "${LIBRAW_DIR}/src/demosaic/xtrans_demosaic.cpp"
  "${LIBRAW_DIR}/src/demosaic/ahd_demosaic.cpp"
  "${LIBRAW_DIR}/src/demosaic/dht_demosaic.cpp"
  "${LIBRAW_DIR}/src/demosaic/aahd_demosaic.cpp"
  "${LIBRAW_DIR}/src/demosaic/dcb_demosaic.cpp"
)

add_library(libraw_static STATIC ${LIBRAW_SOURCES})
target_include_directories(libraw_static PUBLIC "${LIBRAW_DIR}" "${ZLIB_DIR}")
target_compile_definitions(libraw_static PUBLIC LIBRAW_NODLL USE_ZLIB)
target_link_libraries(libraw_static PUBLIC zlib_static)

if(MSVC)
  target_compile_definitions(libraw_static PRIVATE WIN32 _CRT_SECURE_NO_WARNINGS)
  target_compile_options(libraw_static PRIVATE /EHsc /O2 /W0 /MT /openmp)
else()
  target_compile_options(libraw_static PRIVATE -O2 -w)
endif()

# 3. INTENZA Native Offline 16-bit RAW Decoder CLI
add_executable(intenza_raw_decoder "${CMAKE_CURRENT_SOURCE_DIR}/src/intenza_raw_decoder.cpp")
target_link_libraries(intenza_raw_decoder PRIVATE libraw_static)
if(WIN32)
  target_link_libraries(intenza_raw_decoder PRIVATE ws2_32)
endif()
if(MSVC)
  target_compile_definitions(intenza_raw_decoder PRIVATE WIN32 _CRT_SECURE_NO_WARNINGS UNICODE _UNICODE)
  target_compile_options(intenza_raw_decoder PRIVATE /EHsc /O2 /W3 /MT /openmp)
else()
  target_compile_options(intenza_raw_decoder PRIVATE -O2 -Wall)
endif()
else()
  # Cross-platform system LibRaw build (macOS Homebrew / Linux libraw-dev)
  find_package(PkgConfig REQUIRED)
  pkg_check_modules(LIBRAW REQUIRED IMPORTED_TARGET libraw)
  add_executable(intenza_raw_decoder "${CMAKE_CURRENT_SOURCE_DIR}/src/intenza_raw_decoder.cpp")
  target_link_libraries(intenza_raw_decoder PRIVATE PkgConfig::LIBRAW)
  target_compile_options(intenza_raw_decoder PRIVATE -O2 -Wall)
endif()

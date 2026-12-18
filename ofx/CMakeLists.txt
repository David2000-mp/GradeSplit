cmake_minimum_required(VERSION 3.24)
project(GradeSplitFilmOFX VERSION 1.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(GSF_ENABLE_CUDA "Build native NVIDIA CUDA GPU kernels (Blackwell sm_120 + Ada/Ampere)" ON)
option(GSF_ENABLE_METAL "Build native Apple Metal GPU kernels on macOS (Apple Silicon + Intel)" ON)

# Locate DaVinci Resolve's OpenFX 1.4 Developer SDK per OS
if(APPLE)
  set(DEFAULT_OFX_SDK_ROOT "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/OpenFX")
elseif(UNIX)
  set(DEFAULT_OFX_SDK_ROOT "/opt/resolve/Developer/OpenFX")
else()
  set(DEFAULT_OFX_SDK_ROOT "C:/ProgramData/Blackmagic Design/DaVinci Resolve/Support/Developer/OpenFX")
endif()
set(OFX_SDK_ROOT
    "${DEFAULT_OFX_SDK_ROOT}"
    CACHE PATH "Path to DaVinci Resolve OpenFX Developer SDK")

set(OFX_INCLUDE_DIR "${OFX_SDK_ROOT}/OpenFX-1.4/include")
set(OFX_SUPPORT_INC "${OFX_SDK_ROOT}/Support/include")
set(OFX_SUPPORT_LIB "${OFX_SDK_ROOT}/Support/Library")
set(GSF_CORE_INC    "${CMAKE_CURRENT_SOURCE_DIR}/../core/include")

if(NOT EXISTS "${OFX_INCLUDE_DIR}/ofxImageEffect.h")
  message(FATAL_ERROR "OpenFX-1.4 headers not found at ${OFX_INCLUDE_DIR}")
endif()

# Optional CUDA support (auto-verified for Blackwell sm_120; skipped on macOS where Metal is used)
set(GSF_CUDA_ENABLED FALSE)
if(GSF_ENABLE_CUDA AND NOT APPLE)
  # MUST be set before enable_language(CUDA) so CMake does not default to legacy sm_52!
  set(CMAKE_CUDA_ARCHITECTURES "75;86;89;120-real;120-virtual" CACHE STRING "CUDA SM targets" FORCE)
  include(CheckLanguage)
  check_language(CUDA)
  if(CMAKE_CUDA_COMPILER)
    enable_language(CUDA)
    find_package(CUDAToolkit REQUIRED)
    set(CMAKE_CUDA_STANDARD 17)
    set(CMAKE_CUDA_STANDARD_REQUIRED ON)
    set(GSF_CUDA_ENABLED TRUE)
    message(STATUS "[GradeSplitFilm] CUDA enabled: ${CMAKE_CUDA_COMPILER} (Toolkit ${CUDAToolkit_VERSION}), arches=${CMAKE_CUDA_ARCHITECTURES}")
  else()
    message(WARNING "[GradeSplitFilm] CUDA compiler (nvcc) not found — building CPU-only OpenFX bundle!")
  endif()
endif()

# OpenFX C++ Support Library sources (exact 8 core files used by DaVinci Resolve GainPlugin, excluding unused ofxsHWNDInteract.cpp)
set(OFX_SUPPORT_SOURCES
    "${OFX_SUPPORT_LIB}/ofxsCore.cpp"
    "${OFX_SUPPORT_LIB}/ofxsImageEffect.cpp"
    "${OFX_SUPPORT_LIB}/ofxsInteract.cpp"
    "${OFX_SUPPORT_LIB}/ofxsLog.cpp"
    "${OFX_SUPPORT_LIB}/ofxsMultiThread.cpp"
    "${OFX_SUPPORT_LIB}/ofxsParams.cpp"
    "${OFX_SUPPORT_LIB}/ofxsProperty.cpp"
    "${OFX_SUPPORT_LIB}/ofxsPropertyValidation.cpp"
)

# Build GradeSplitFilm.ofx (OpenFX bundle DLL)
set(OFX_PLUGIN_SOURCES
    "${CMAKE_CURRENT_SOURCE_DIR}/src/GradeSplitOfxPlugin.cpp"
    ${OFX_SUPPORT_SOURCES}
)

if(GSF_CUDA_ENABLED)
  list(APPEND OFX_PLUGIN_SOURCES "${CMAKE_CURRENT_SOURCE_DIR}/src/CudaKernels.cu")
endif()

add_library(GradeSplitFilm SHARED ${OFX_PLUGIN_SOURCES})

target_include_directories(GradeSplitFilm PRIVATE
    "${GSF_CORE_INC}"
    "${OFX_INCLUDE_DIR}"
    "${OFX_SUPPORT_INC}"
)

target_compile_definitions(GradeSplitFilm PRIVATE
    NOMINMAX
    WIN32_LEAN_AND_MEAN
    _CRT_SECURE_NO_WARNINGS
    OFX_EXTENSIONS_RESOLVE
    OFX_SUPPORTS_OPENGLRENDER
)

if(WIN32)
  target_link_libraries(GradeSplitFilm PRIVATE ole32 windowscodecs comdlg32)
endif()

if(GSF_CUDA_ENABLED)
  target_compile_definitions(GradeSplitFilm PRIVATE GSF_ENABLE_CUDA=1)
  # Link static CUDA runtime so GradeSplitFilm.ofx has ZERO external cudart DLL version conflicts!
  target_link_libraries(GradeSplitFilm PRIVATE CUDA::cudart_static)
  set_target_properties(GradeSplitFilm PROPERTIES CUDA_ARCHITECTURES "75;86;89;120-real;120-virtual")
endif()

if(MSVC)
  target_compile_options(GradeSplitFilm PRIVATE
      $<$<COMPILE_LANGUAGE:CXX>:/O2 /W3 /EHsc /bigobj>
      $<$<COMPILE_LANGUAGE:CUDA>:-O3 --use_fast_math -Xcompiler=/EHsc>
  )
endif()

# Output directly into standard OpenFX bundle hierarchy per OS:
#   Windows: build/GradeSplitFilm.ofx.bundle/Contents/Win64/GradeSplitFilm.ofx
#   macOS:   build/GradeSplitFilm.ofx.bundle/Contents/MacOS/GradeSplitFilm.ofx
#   Linux:   build/GradeSplitFilm.ofx.bundle/Contents/Linux-x86-64/GradeSplitFilm.ofx
if(APPLE)
  set(OFX_ARCH_SUBDIR "MacOS")
elseif(UNIX)
  set(OFX_ARCH_SUBDIR "Linux-x86-64")
else()
  set(OFX_ARCH_SUBDIR "Win64")
endif()
set(BUNDLE_BIN_DIR "${CMAKE_BINARY_DIR}/GradeSplitFilm.ofx.bundle/Contents/${OFX_ARCH_SUBDIR}")
set_target_properties(GradeSplitFilm PROPERTIES
    PREFIX ""
    SUFFIX ".ofx"
    RUNTIME_OUTPUT_DIRECTORY "${BUNDLE_BIN_DIR}"
    RUNTIME_OUTPUT_DIRECTORY_RELEASE "${BUNDLE_BIN_DIR}"
    RUNTIME_OUTPUT_DIRECTORY_DEBUG "${BUNDLE_BIN_DIR}"
    LIBRARY_OUTPUT_DIRECTORY "${BUNDLE_BIN_DIR}"
)

if(APPLE AND GSF_ENABLE_METAL)
  find_program(XCRUN_EXECUTABLE xcrun)
  if(XCRUN_EXECUTABLE)
    set(METAL_SRC "${CMAKE_CURRENT_SOURCE_DIR}/src/MetalKernels.metal")
    set(METAL_AIR "${CMAKE_BINARY_DIR}/MetalKernels.air")
    set(METAL_LIB "${BUNDLE_BIN_DIR}/GradeSplitFilm.metallib")
    add_custom_command(
        OUTPUT "${METAL_AIR}"
        COMMAND "${XCRUN_EXECUTABLE}" -sdk macosx metal -c "${METAL_SRC}" -o "${METAL_AIR}"
        DEPENDS "${METAL_SRC}"
        COMMENT "[GradeSplitFilm] Compiling Apple Metal kernels (MetalKernels.metal)"
        VERBATIM
    )
    add_custom_command(
        OUTPUT "${METAL_LIB}"
        COMMAND "${CMAKE_COMMAND}" -E make_directory "${BUNDLE_BIN_DIR}"
        COMMAND "${XCRUN_EXECUTABLE}" -sdk macosx metallib "${METAL_AIR}" -o "${METAL_LIB}"
        DEPENDS "${METAL_AIR}"
        COMMENT "[GradeSplitFilm] Linking Apple Metal library (GradeSplitFilm.metallib)"
        VERBATIM
    )
    add_custom_target(GradeSplitFilmMetalLib ALL DEPENDS "${METAL_LIB}")
    add_dependencies(GradeSplitFilm GradeSplitFilmMetalLib)
    target_compile_definitions(GradeSplitFilm PRIVATE GSF_ENABLE_METAL=1)
    target_link_libraries(GradeSplitFilm PRIVATE "-framework Metal" "-framework Foundation")
    message(STATUS "[GradeSplitFilm] Apple Metal shaders enabled: ${METAL_LIB}")
  else()
    message(WARNING "[GradeSplitFilm] xcrun not found — building macOS OpenFX without Metal metallib")
  endif()
endif()

# ============================================================================
# NATIVE C++17 + CUDA UNIT, PARITY & 1080p/4K/6K BENCHMARK TEST RUNNER
# ============================================================================
set(TEST_SOURCES "${CMAKE_CURRENT_SOURCE_DIR}/tests/gradesplit_core_tests.cpp")
if(GSF_CUDA_ENABLED)
  list(APPEND TEST_SOURCES "${CMAKE_CURRENT_SOURCE_DIR}/src/CudaKernels.cu")
endif()

add_executable(gradesplit_core_tests ${TEST_SOURCES})
target_include_directories(gradesplit_core_tests PRIVATE
    "${GSF_CORE_INC}"
    "${OFX_INCLUDE_DIR}"
)
target_compile_definitions(gradesplit_core_tests PRIVATE
    NOMINMAX
    WIN32_LEAN_AND_MEAN
    _CRT_SECURE_NO_WARNINGS
    GSF_OFX_BUNDLE_PATH="${BUNDLE_BIN_DIR}/GradeSplitFilm.ofx"
)
if(WIN32)
  target_link_libraries(gradesplit_core_tests PRIVATE ole32 windowscodecs comdlg32)
endif()
if(GSF_CUDA_ENABLED)
  target_compile_definitions(gradesplit_core_tests PRIVATE GSF_ENABLE_CUDA=1)
  target_link_libraries(gradesplit_core_tests PRIVATE CUDA::cudart_static)
  set_target_properties(gradesplit_core_tests PROPERTIES CUDA_ARCHITECTURES "75;86;89;120-real;120-virtual")
endif()
if(MSVC)
  target_compile_options(gradesplit_core_tests PRIVATE
      $<$<COMPILE_LANGUAGE:CXX>:/O2 /W3 /EHsc>
      $<$<COMPILE_LANGUAGE:CUDA>:-O3 --use_fast_math -Xcompiler=/EHsc>
  )
endif()

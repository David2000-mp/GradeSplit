cmake_minimum_required(VERSION 3.24)
project(GradeSplitFilmPremiere VERSION 1.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(GSF_ENABLE_CUDA "Build native NVIDIA CUDA GPU kernels for Premiere Mercury Playback Engine" ON)

set(GSF_CORE_INC "${CMAKE_CURRENT_SOURCE_DIR}/../core/include")
set(GSF_OFX_CUDA "${CMAKE_CURRENT_SOURCE_DIR}/../ofx/src/CudaKernels.cu")

# Optional Adobe After Effects / Premiere Pro SDK root (download free from Adobe Developer Console)
set(ADOBE_AE_SDK_ROOT "$ENV{ADOBE_AE_SDK_ROOT}" CACHE PATH "Path to Adobe After Effects / Premiere Pro SDK root (containing Examples/Headers)")
if(NOT ADOBE_AE_SDK_ROOT AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/sdk/Examples/Headers/AE_Effect.h")
  set(ADOBE_AE_SDK_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/sdk" CACHE PATH "" FORCE)
endif()

set(GSF_CUDA_ENABLED FALSE)
if(GSF_ENABLE_CUDA)
  set(CMAKE_CUDA_ARCHITECTURES "75;86;89;120-real;120-virtual" CACHE STRING "CUDA SM targets" FORCE)
  include(CheckLanguage)
  check_language(CUDA)
  if(CMAKE_CUDA_COMPILER)
    enable_language(CUDA)
    find_package(CUDAToolkit REQUIRED)
    set(CMAKE_CUDA_STANDARD 17)
    set(CMAKE_CUDA_STANDARD_REQUIRED ON)
    set(GSF_CUDA_ENABLED TRUE)
    message(STATUS "[GradeSplitFilm-Premiere] CUDA enabled: ${CMAKE_CUDA_COMPILER} (Toolkit ${CUDAToolkit_VERSION})")
  else()
    message(WARNING "[GradeSplitFilm-Premiere] CUDA compiler (nvcc) not found — building CPU-only Premiere targets.")
  endif()
endif()

# ---------------------------------------------------------------------------
# 1. Native Premiere BGRA/ARGB/CUDA Bridge Verification Suite (always built!)
# ---------------------------------------------------------------------------
set(TEST_SOURCES
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_premiere_bridge.cpp"
)
if(GSF_CUDA_ENABLED)
  list(APPEND TEST_SOURCES
      "${CMAKE_CURRENT_SOURCE_DIR}/src/PremiereCudaAdapter.cu"
      "${GSF_OFX_CUDA}"
  )
endif()

add_executable(gradesplit_premiere_tests ${TEST_SOURCES})
target_include_directories(gradesplit_premiere_tests PRIVATE
    "${GSF_CORE_INC}"
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)
target_compile_definitions(gradesplit_premiere_tests PRIVATE
    NOMINMAX
    WIN32_LEAN_AND_MEAN
    _CRT_SECURE_NO_WARNINGS
)
if(GSF_CUDA_ENABLED)
  target_compile_definitions(gradesplit_premiere_tests PRIVATE GSF_HAS_CUDA=1)
  target_link_libraries(gradesplit_premiere_tests PRIVATE CUDA::cudart_static)
  set_target_properties(gradesplit_premiere_tests PROPERTIES CUDA_SEPARABLE_COMPILATION OFF)
endif()

# ---------------------------------------------------------------------------
# 2. Native Adobe Premiere Pro / After Effects Plugin (`GradeSplitFilm.aex`)
#    Built automatically when ADOBE_AE_SDK_ROOT (or `premiere/sdk`) is present!
# ---------------------------------------------------------------------------
set(AE_HEADERS "${ADOBE_AE_SDK_ROOT}/Examples/Headers")
if(EXISTS "${AE_HEADERS}/AE_Effect.h")
  message(STATUS "[GradeSplitFilm-Premiere] Adobe SDK detected at ${ADOBE_AE_SDK_ROOT} — building GradeSplitFilm.aex!")
  set(AEX_SOURCES
      "${CMAKE_CURRENT_SOURCE_DIR}/src/GradeSplitPremierePlugin.cpp"
  )
  if(GSF_CUDA_ENABLED)
    list(APPEND AEX_SOURCES
        "${CMAKE_CURRENT_SOURCE_DIR}/src/PremiereCudaAdapter.cu"
        "${GSF_OFX_CUDA}"
    )
  endif()

  add_library(GradeSplitFilmPremiere SHARED ${AEX_SOURCES})
  set_target_properties(GradeSplitFilmPremiere PROPERTIES
      OUTPUT_NAME "GradeSplitFilm"
      PREFIX ""
      SUFFIX ".aex"
  )
  target_include_directories(GradeSplitFilmPremiere PRIVATE
      "${GSF_CORE_INC}"
      "${CMAKE_CURRENT_SOURCE_DIR}/src"
      "${AE_HEADERS}"
      "${AE_HEADERS}/SP"
      "${AE_HEADERS}/Win"
      "${ADOBE_AE_SDK_ROOT}/Examples/Util"
  )
  target_compile_definitions(GradeSplitFilmPremiere PRIVATE
      NOMINMAX
      WIN32_LEAN_AND_MEAN
      _CRT_SECURE_NO_WARNINGS
      MSWindows=1
  )
  if(GSF_CUDA_ENABLED)
    target_compile_definitions(GradeSplitFilmPremiere PRIVATE GSF_HAS_CUDA=1)
    target_link_libraries(GradeSplitFilmPremiere PRIVATE CUDA::cudart_static)
  endif()
else()
  message(STATUS "[GradeSplitFilm-Premiere] Adobe SDK not found (set ADOBE_AE_SDK_ROOT or place SDK in premiere/sdk/) — built native BGRA/CUDA test suite only. See premiere/README.md.")
endif()

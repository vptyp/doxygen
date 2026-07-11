add_test(NAME ai_search_index_unit
  COMMAND ${CMAKE_COMMAND} -E env PYTHONDONTWRITEBYTECODE=1
    ${Python_EXECUTABLE} -m unittest
    ${CMAKE_CURRENT_SOURCE_DIR}/tests/test_build_index.py
    ${CMAKE_CURRENT_SOURCE_DIR}/tests/test_prepare_header.py
)

add_test(NAME ai_search_pipeline
  COMMAND ${CMAKE_COMMAND} -E env PYTHONDONTWRITEBYTECODE=1
    ${Python_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/test_pipeline.py
    --doxygen $<TARGET_FILE:doxygen>
)

find_program(NODE_EXECUTABLE NAMES node)
if(NODE_EXECUTABLE)
  add_test(NAME ai_search_browser_mock
    COMMAND ${NODE_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/test_ai_search.js
  )
endif()

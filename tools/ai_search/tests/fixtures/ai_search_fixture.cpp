/** \file ai_search_fixture.cpp
 *  \brief A compact Doxygen input used by the AI-search integration test.
 *  \defgroup upload Upload subsystem
 *  \brief Components involved in sending uploads.
 *  @{ 
 */

namespace primary {
/** Retry an upload with a bounded number of attempts. */
int retry(int attempts) { return attempts; }
}

namespace secondary {
/** A same-named symbol in another namespace. */
int retry(int attempts) { return attempts + 1; }
}

/** Base type for upload handlers. */
class UploadBase {};

/** Handles retrying failed uploads. */
class UploadManager : public UploadBase {
public:
  /**
   * Retry the active upload.
   *
   * \param attempts Maximum retry count.
   * \return True once the upload completes.
   */
  bool retryUpload(int attempts) { return prepareUpload(attempts) > 0; }

private:
  /** Prepare an upload before a retry. */
  int prepareUpload(int attempts) { return attempts; }
};

int undocumented_helper() { return 0; }

/** @} */

/** \page upload_overview Upload overview
 *  Failed uploads are retried by \ref UploadManager::retryUpload.
 */

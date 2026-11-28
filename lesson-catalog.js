const input = document.getElementById('lesson-files');
const status = document.getElementById('catalog-status');
const importStatus = document.getElementById('lesson-import-status');
const validPath = /^lessons\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.json$/i;

async function loadJson(path) {
  const url = new URL(path, import.meta.url);
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const source = (await response.text()).replace(/^\uFEFF/, '');
  JSON.parse(source);
  return source;
}

function waitForLessonBoard() {
  if (!input.disabled) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const observer = new MutationObserver(() => {
      if (!input.disabled) finish();
      else if (importStatus.textContent.includes('could not load')) {
        finish(new Error('The lesson board could not load.'));
      }
    });
    const timer = setTimeout(() => finish(new Error('The lesson board did not finish loading.')), 15000);
    observer.observe(input, { attributes: true, attributeFilter: ['disabled'] });
    observer.observe(importStatus, { childList: true, subtree: true });

    function finish(error) {
      clearTimeout(timer);
      observer.disconnect();
      if (error) reject(error);
      else resolve();
    }
  });
}

async function loadCatalog() {
  try {
    const catalog = JSON.parse(await loadJson('./lesson-catalog.json'));
    if (!Array.isArray(catalog?.files)) throw new Error('Expected a files array.');

    const paths = [...new Set(catalog.files)];
    if (!paths.length) {
      status.textContent = 'No lessons yet. Add lesson files to your project and list them in lesson-catalog.json.';
      return;
    }

    const files = new DataTransfer();
    const errors = [];
    for (const path of paths) {
      if (typeof path !== 'string' || !validPath.test(path)) {
        errors.push(`Invalid lesson path: ${String(path)}`);
        continue;
      }

      try {
        const source = await loadJson(path);
        files.items.add(new File([source], path.split('/').at(-1), { type: 'application/json' }));
      } catch (error) {
        errors.push(`Could not open ${path}: ${error.message}`);
      }
    }

    status.textContent = errors.join('\n');
    status.hidden = !errors.length;
    if (!files.files.length) return;

    await waitForLessonBoard();

    // Use the existing lesson parser and validation without a visible file picker.
    input.files = files.files;
    input.dispatchEvent(new Event('change'));
    importStatus.hidden = false;
  } catch (error) {
    status.hidden = false;
    status.textContent = `Could not load the lesson list. ${error.message}`;
  }
}

loadCatalog();
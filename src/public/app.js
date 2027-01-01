document.addEventListener('DOMContentLoaded', () => {
  initFilterAndSearch();
  initPhotoDropzone();
  initMobileReportToggle();
  initPasswordToggle();
  initAdminControls();
});

function initFilterAndSearch() {
  const filterButtons = Array.from(document.querySelectorAll('[data-filter-status]'));
  const searchInput = document.querySelector('[data-search-input]');
  const items = Array.from(document.querySelectorAll('[data-filter-item]'));
  const emptyFilterState = document.getElementById('empty-filter-state');

  if (filterButtons.length === 0 && !searchInput) return;

  let activeStatus = 'all';

  function applyFilters() {
    const query = (searchInput?.value || '').trim().toLowerCase();
    let visibleCount = 0;

    for (const item of items) {
      const status = item.getAttribute('data-status') || '';
      const searchText = (item.getAttribute('data-search') || '').toLowerCase();
      const matchesStatus = activeStatus === 'all' || status === activeStatus;
      const matchesQuery = !query || searchText.includes(query);
      const visible = matchesStatus && matchesQuery;
      item.hidden = !visible;
      if (visible) visibleCount += 1;
    }

    if (emptyFilterState) {
      emptyFilterState.hidden = items.length === 0 || visibleCount > 0;
    }
  }

  for (const btn of filterButtons) {
    btn.addEventListener('click', () => {
      activeStatus = btn.getAttribute('data-filter-status') || 'all';
      for (const other of filterButtons) {
        const isSame = other.getAttribute('data-filter-status') === activeStatus;
        other.classList.toggle('is-active', isSame);
        if (other.hasAttribute('aria-pressed')) {
          other.setAttribute('aria-pressed', isSame ? 'true' : 'false');
        }
      }
      applyFilters();
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', applyFilters);
  }
}

function initPhotoDropzone() {
  const dropzone = document.querySelector('[data-dropzone]');
  const input = document.querySelector('[data-photo-input]');
  const preview = document.getElementById('photo-preview');
  const previewImg = document.getElementById('photo-preview-img');
  const previewName = document.getElementById('photo-preview-name');
  const previewSize = document.getElementById('photo-preview-size');
  const sizeWarning = document.getElementById('photo-size-warning');

  if (!dropzone || !input || !preview || !previewImg) return;

  let activeObjectUrl = null;
  const maxBytes = 2 * 1024 * 1024;

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function updatePreview(file) {
    if (activeObjectUrl) {
      URL.revokeObjectURL(activeObjectUrl);
      activeObjectUrl = null;
    }

    if (!file) {
      preview.hidden = true;
      if (sizeWarning) sizeWarning.hidden = true;
      return;
    }

    if (sizeWarning) {
      sizeWarning.hidden = file.size <= maxBytes;
    }

    if (previewName) previewName.textContent = file.name;
    if (previewSize) previewSize.textContent = formatBytes(file.size);

    activeObjectUrl = URL.createObjectURL(file);
    previewImg.src = activeObjectUrl;
    preview.hidden = false;
  }

  input.addEventListener('change', () => {
    updatePreview(input.files?.[0] || null);
  });

  ['dragenter', 'dragover'].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropzone.classList.add('is-dragover');
    });
  });

  ['dragleave', 'drop'].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropzone.classList.remove('is-dragover');
    });
  });

  dropzone.addEventListener('drop', (event) => {
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const dt = new DataTransfer();
    dt.items.add(files[0]);
    input.files = dt.files;
    updatePreview(files[0]);
  });
}

function initMobileReportToggle() {
  const toggleBtn = document.querySelector('[data-toggle-report-form]');
  const panel = document.getElementById('report-panel');
  if (!toggleBtn || !panel) return;

  toggleBtn.addEventListener('click', () => {
    const isCollapsed = panel.classList.toggle('is-collapsed-mobile');
    toggleBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    if (!isCollapsed) {
      panel.querySelector('input[name="title"]')?.focus();
    }
  });
}

function initPasswordToggle() {
  const btn = document.querySelector('[data-toggle-password]');
  const input = document.getElementById('admin-password-input');
  if (!btn || !input) return;

  btn.addEventListener('click', () => {
    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    btn.textContent = isPassword ? 'Sembunyikan' : 'Tampilkan';
    btn.setAttribute('aria-pressed', isPassword ? 'true' : 'false');
  });
}

function initAdminControls() {
  const selects = Array.from(document.querySelectorAll('[data-status-select]'));
  for (const select of selects) {
    const initial = select.getAttribute('data-initial-status') || select.value;
    const form = select.closest('form');
    const saveBtn = form?.querySelector('.btn-save');
    if (!saveBtn) continue;

    select.addEventListener('change', () => {
      saveBtn.classList.toggle('is-dirty', select.value !== initial);
    });
  }

  const confirmForms = Array.from(document.querySelectorAll('form[data-confirm]'));
  const dialog = document.getElementById('confirm-dialog');
  const dialogText = document.getElementById('confirm-dialog-message');
  const confirmOk = document.getElementById('confirm-dialog-ok');
  const confirmCancel = document.getElementById('confirm-dialog-cancel');

  let pendingForm = null;

  for (const form of confirmForms) {
    form.addEventListener('submit', (event) => {
      if (form.dataset.confirmed === 'true') return;
      const msg = form.getAttribute('data-confirm') || 'Lanjutkan tindakan ini?';

      if (dialog && typeof dialog.showModal === 'function' && dialogText) {
        event.preventDefault();
        pendingForm = form;
        dialogText.textContent = msg;
        dialog.showModal();
      } else if (!window.confirm(msg)) {
        event.preventDefault();
      }
    });
  }

  if (dialog && confirmOk && confirmCancel) {
    confirmCancel.addEventListener('click', () => {
      pendingForm = null;
      dialog.close();
    });

    confirmOk.addEventListener('click', () => {
      if (!pendingForm) {
        dialog.close();
        return;
      }
      const target = pendingForm;
      pendingForm = null;
      target.dataset.confirmed = 'true';
      dialog.close();
      target.requestSubmit ? target.requestSubmit() : target.submit();
    });
  }
}

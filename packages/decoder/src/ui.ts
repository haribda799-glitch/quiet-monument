import {
  RecoveryController,
  formatDuration,
  formatEditionBadge,
  formatFileSize,
  formatRecoveryError,
  inspectLocationForRecovery,
  type UnlockedRelicSession,
} from './controller.js';

type SourceTab = 'local' | 'network';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className.length > 0) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

/**
 * Mounts the standalone Quiet Monument recovery & reader interface into `root`.
 */
export function mountDecoderApp(
  root: HTMLElement,
  controller: RecoveryController = new RecoveryController(),
): { destroy: () => void } {
  const initialHints = inspectLocationForRecovery({
    hash: typeof window !== 'undefined' ? window.location.hash : '',
    search: typeof window !== 'undefined' ? window.location.search : '',
  });

  let activeTab: SourceTab = initialHints.networkSource !== null ? 'network' : 'local';
  let selectedFile: { name: string; bytes: Uint8Array } | null = null;
  let networkSourceValue = initialHints.networkSource ?? '';
  let customGatewayValue = '';
  let expectedChecksumValue = initialHints.expectedChecksum ?? '';
  let recoveryKeyValue = initialHints.dekBase58 ?? '';
  let statusMessage: { kind: 'info' | 'error'; text: string } | null =
    initialHints.dekBase58 !== null
      ? {
          kind: 'info',
          text: 'Recovery Key loaded from your Family Pass link. Select the encrypted archive file or enter its Permanent Network address to unlock.',
        }
      : null;
  let isBusy = false;

  function clearRoot(): void {
    while (root.firstChild !== null) {
      root.removeChild(root.firstChild);
    }
  }

  function triggerDownload(bytes: Uint8Array, filename: string): void {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleFileSelection(file: File | undefined): Promise<void> {
    if (file === undefined) {
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      selectedFile = {
        name: file.name,
        bytes: new Uint8Array(buffer),
      };
      statusMessage = null;
      render();
    } catch {
      statusMessage = {
        kind: 'error',
        text: 'Could not read the selected file from disk. Please try choosing the file again.',
      };
      render();
    }
  }

  async function handleUnlock(): Promise<void> {
    if (isBusy) {
      return;
    }
    isBusy = true;
    statusMessage = { kind: 'info', text: 'Verifying and unlocking archive...' };
    render();

    try {
      if (activeTab === 'local') {
        if (selectedFile === null) {
          throw new Error('Please choose or drop a .relic.enc archive file first.');
        }
        await controller.unlockFromBytes({
          encryptedBytes: selectedFile.bytes,
          dekBase58: recoveryKeyValue,
          expectedChecksum: expectedChecksumValue,
        });
      } else {
        await controller.unlockFromNetwork({
          source: networkSourceValue,
          dekBase58: recoveryKeyValue,
          expectedChecksum: expectedChecksumValue,
          customGatewayUrl: customGatewayValue,
        });
      }
      statusMessage = null;
    } catch (err) {
      statusMessage = {
        kind: 'error',
        text: formatRecoveryError(err),
      };
    } finally {
      isBusy = false;
      render();
    }
  }

  function renderLockedView(): void {
    const shell = el('div', 'recovery-shell');

    const header = el('header', 'brand-header');
    header.appendChild(el('p', 'brand-eyebrow', 'Quiet Monument · Offline Recovery'));
    header.appendChild(el('h1', 'brand-title', 'Open a Family Relic'));
    header.appendChild(
      el(
        'p',
        'brand-subtitle',
        'Decrypt and read a preserved memorial directly in your browser. Nothing is uploaded or sent to any server.',
      ),
    );
    shell.appendChild(header);

    const card = el('section', 'archival-card');
    card.setAttribute('aria-label', 'Archive Recovery Form');

    // Source tabs
    const tabRow = el('div', 'tab-row');
    tabRow.setAttribute('role', 'tablist');

    const tabLocal = el('button', 'tab-btn', 'Open Local File');
    tabLocal.type = 'button';
    tabLocal.setAttribute('role', 'tab');
    tabLocal.setAttribute('aria-selected', activeTab === 'local' ? 'true' : 'false');
    tabLocal.addEventListener('click', () => {
      activeTab = 'local';
      statusMessage = null;
      render();
    });

    const tabNetwork = el('button', 'tab-btn', 'Fetch from Permanent Network');
    tabNetwork.type = 'button';
    tabNetwork.setAttribute('role', 'tab');
    tabNetwork.setAttribute('aria-selected', activeTab === 'network' ? 'true' : 'false');
    tabNetwork.addEventListener('click', () => {
      activeTab = 'network';
      statusMessage = null;
      render();
    });

    tabRow.appendChild(tabLocal);
    tabRow.appendChild(tabNetwork);
    card.appendChild(tabRow);

    if (statusMessage !== null) {
      const banner = el(
        'div',
        `status-banner ${statusMessage.kind === 'error' ? 'status-banner--error' : 'status-banner--info'}`,
        statusMessage.text,
      );
      banner.setAttribute('role', statusMessage.kind === 'error' ? 'alert' : 'status');
      banner.setAttribute('aria-live', 'polite');
      card.appendChild(banner);
    }

    const form = el('form');
    form.noValidate = true;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void handleUnlock();
    });

    if (activeTab === 'local') {
      const fileGroup = el('div', 'field-group');
      const fileLabel = el('span', 'field-label', 'Encrypted Relic File (.relic.enc)');
      fileGroup.appendChild(fileLabel);

      const dropzone = el('label', 'dropzone');
      dropzone.tabIndex = 0;

      const fileInput = el('input', 'file-input-hidden');
      fileInput.type = 'file';
      fileInput.accept = '.enc,.relic.enc,application/octet-stream';
      fileInput.addEventListener('change', () => {
        void handleFileSelection(fileInput.files?.[0]);
      });

      const dropTitle = el(
        'p',
        'dropzone-title',
        selectedFile !== null ? selectedFile.name : 'Choose or drop a .relic.enc file',
      );
      const dropMeta = el(
        'p',
        'dropzone-meta',
        selectedFile !== null
          ? `${formatFileSize(selectedFile.bytes.byteLength)} · Ready to unlock offline`
          : 'Works completely offline from local disk or backup drive',
      );

      dropzone.appendChild(fileInput);
      dropzone.appendChild(dropTitle);
      dropzone.appendChild(dropMeta);

      dropzone.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          fileInput.click();
        }
      });

      dropzone.addEventListener('dragover', (event) => {
        event.preventDefault();
        dropzone.classList.add('is-dragover');
      });
      dropzone.addEventListener('dragleave', () => {
        dropzone.classList.remove('is-dragover');
      });
      dropzone.addEventListener('drop', (event) => {
        event.preventDefault();
        dropzone.classList.remove('is-dragover');
        void handleFileSelection(event.dataTransfer?.files[0]);
      });

      fileGroup.appendChild(dropzone);
      form.appendChild(fileGroup);
    } else {
      const sourceGroup = el('div', 'field-group');
      const sourceLabel = el(
        'label',
        'field-label',
        'Permanent Network Address (ar:// or 0g://)',
      );
      sourceLabel.htmlFor = 'network-source-input';
      const sourceInput = el('input', 'text-input text-input--mono');
      sourceInput.id = 'network-source-input';
      sourceInput.type = 'text';
      sourceInput.autocomplete = 'off';
      sourceInput.spellcheck = false;
      sourceInput.placeholder = 'e.g. ar://<id>, 0g://0x..., Arweave ID, or https://...';
      sourceInput.value = networkSourceValue;
      sourceInput.addEventListener('input', () => {
        networkSourceValue = sourceInput.value;
      });
      sourceGroup.appendChild(sourceLabel);
      sourceGroup.appendChild(sourceInput);
      sourceGroup.appendChild(
        el(
          'p',
          'field-hint',
          'Supports Arweave (ar:// or ID), 0G Storage (0g://0x...), and direct https:// gateway links.',
        ),
      );

      const gatewayDetails = el('details', 'gateway-details');
      gatewayDetails.open = customGatewayValue.trim().length > 0;
      gatewayDetails.appendChild(
        el('summary', 'gateway-summary', 'Custom Gateway / Indexer URL (optional)'),
      );
      const gatewayInput = el('input', 'text-input text-input--mono');
      gatewayInput.type = 'url';
      gatewayInput.autocomplete = 'off';
      gatewayInput.spellcheck = false;
      gatewayInput.placeholder = 'https://arweave.net or https://indexer-storage-turbo.0g.ai';
      gatewayInput.value = customGatewayValue;
      gatewayInput.addEventListener('input', () => {
        customGatewayValue = gatewayInput.value;
      });
      gatewayDetails.appendChild(gatewayInput);
      sourceGroup.appendChild(gatewayDetails);

      form.appendChild(sourceGroup);
    }

    // Optional verification checksum (applicable to both local and network verification)
    const checksumGroup = el('div', 'field-group');
    const checksumLabel = el(
      'label',
      'field-label',
      'Verification Checksum (Optional · SHA-256)',
    );
    checksumLabel.htmlFor = 'checksum-input';
    const checksumInput = el('input', 'text-input text-input--mono');
    checksumInput.id = 'checksum-input';
    checksumInput.type = 'text';
    checksumInput.autocomplete = 'off';
    checksumInput.spellcheck = false;
    checksumInput.placeholder = 'Optional 64-character hex or 0x... checksum from Relic Passport';
    checksumInput.value = expectedChecksumValue;
    checksumInput.addEventListener('input', () => {
      expectedChecksumValue = checksumInput.value;
    });
    checksumGroup.appendChild(checksumLabel);
    checksumGroup.appendChild(checksumInput);
    form.appendChild(checksumGroup);

    // Base58 Recovery Key
    const keyGroup = el('div', 'field-group');
    const keyLabel = el('label', 'field-label', 'Recovery Key (Base58)');
    keyLabel.htmlFor = 'recovery-key-input';
    const keyInput = el('input', 'text-input text-input--mono');
    keyInput.id = 'recovery-key-input';
    keyInput.type = 'text';
    keyInput.autocomplete = 'off';
    keyInput.spellcheck = false;
    keyInput.placeholder = 'Paste Base58 Recovery Key from Family Pass or printed passport';
    keyInput.value = recoveryKeyValue;
    keyInput.addEventListener('input', () => {
      recoveryKeyValue = keyInput.value;
    });
    keyGroup.appendChild(keyLabel);
    keyGroup.appendChild(keyInput);
    if (initialHints.dekBase58 !== null) {
      keyGroup.appendChild(
        el('p', 'field-hint field-hint--amber', 'Pre-filled from #k= fragment in the address bar.'),
      );
    }
    form.appendChild(keyGroup);

    const actionsRow = el('div', 'actions-row');
    const submitBtn = el(
      'button',
      'pill-btn pill-btn--primary',
      isBusy ? 'Unlocking...' : 'Unlock Monument',
    );
    submitBtn.type = 'submit';
    submitBtn.disabled = isBusy;
    actionsRow.appendChild(submitBtn);
    form.appendChild(actionsRow);

    card.appendChild(form);
    shell.appendChild(card);

    shell.appendChild(
      el(
        'p',
        'recovery-footnote',
        'Self-contained offline reader · Keys stay strictly in your browser memory and URL fragment.',
      ),
    );

    root.appendChild(shell);
  }

  function renderUnlockedView(session: UnlockedRelicSession): void {
    const { manifest, objectUrls } = session;
    const reader = el('div', 'reader-shell');

    // Top Action Bar
    const topbar = el('header', 'reader-topbar');
    topbar.appendChild(el('span', 'edition-badge', formatEditionBadge(manifest.relic_meta.edition)));

    const actions = el('div', 'reader-actions');

    const exportBtn = el(
      'button',
      'pill-btn pill-btn--secondary',
      'Download Unencrypted Archive (.zip)',
    );
    exportBtn.type = 'button';
    exportBtn.addEventListener('click', async () => {
      exportBtn.disabled = true;
      exportBtn.textContent = 'Preparing Archive...';
      try {
        const { zipBytes, filename } = await controller.exportUnencryptedZip();
        triggerDownload(zipBytes, filename);
      } catch (err) {
        statusMessage = { kind: 'error', text: formatRecoveryError(err) };
      } finally {
        exportBtn.disabled = false;
        exportBtn.textContent = 'Download Unencrypted Archive (.zip)';
      }
    });

    const lockBtn = el('button', 'pill-btn pill-btn--primary', 'Lock & Clear Memory');
    lockBtn.type = 'button';
    lockBtn.addEventListener('click', () => {
      controller.lockAndClearMemory();
      statusMessage = {
        kind: 'info',
        text: 'Decrypted media and memory buffers have been cleared.',
      };
      render();
    });

    actions.appendChild(exportBtn);
    actions.appendChild(lockBtn);
    topbar.appendChild(actions);
    reader.appendChild(topbar);

    if (statusMessage !== null) {
      const banner = el(
        'div',
        `status-banner ${statusMessage.kind === 'error' ? 'status-banner--error' : 'status-banner--info'}`,
        statusMessage.text,
      );
      banner.setAttribute('role', 'alert');
      reader.appendChild(banner);
    }

    // Monument Cover Spread
    const main = el('main');
    const cover = el('section', 'cover-spread');

    const portraitMat = el('div', 'portrait-mat');
    const portraitFrame = el('div', 'portrait-frame');
    const portraitImg = el('img', 'portrait-img');
    portraitImg.src = objectUrls.portraitUrl;
    portraitImg.alt = `Portrait of ${manifest.core.full_name}`;
    portraitFrame.appendChild(portraitImg);
    portraitMat.appendChild(portraitFrame);
    cover.appendChild(portraitMat);

    const editorial = el('div', 'cover-editorial');
    const datesDisplay = `${manifest.core.birth_date_display} — ${manifest.core.death_date_display}`;
    editorial.appendChild(el('p', 'cover-dates', datesDisplay));
    editorial.appendChild(el('h1', 'cover-name', manifest.core.full_name));

    if (manifest.core.note !== undefined && manifest.core.note.trim().length > 0) {
      editorial.appendChild(el('p', 'cover-note', manifest.core.note));
    }

    if (manifest.core.voice !== undefined && objectUrls.voiceUrl !== null) {
      const voiceBox = el('div', 'voice-box');
      const voiceHeader = el('div', 'voice-header');
      voiceHeader.appendChild(
        el('span', undefined, `Voice note · ${formatDuration(manifest.core.voice.duration_sec)}`),
      );
      voiceBox.appendChild(voiceHeader);

      const audio = el('audio', 'voice-audio');
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = objectUrls.voiceUrl;
      voiceBox.appendChild(audio);

      if (
        typeof manifest.core.voice.transcript === 'string' &&
        manifest.core.voice.transcript.trim().length > 0
      ) {
        voiceBox.appendChild(el('p', 'voice-transcript', manifest.core.voice.transcript));
      }
      editorial.appendChild(voiceBox);
    }

    cover.appendChild(editorial);
    main.appendChild(cover);

    // Optional Stories Section
    if (manifest.stories !== undefined && manifest.stories.length > 0) {
      const storiesSection = el('section', 'archival-section');
      storiesSection.appendChild(el('h2', 'section-eyebrow', 'Stories'));
      const list = el('div', 'stories-list');

      for (const story of manifest.stories) {
        const card = el('article', 'story-card');
        if (story.period_display.trim().length > 0) {
          card.appendChild(el('p', 'story-period', story.period_display));
        }
        card.appendChild(el('h3', 'story-title', story.title));
        card.appendChild(el('p', 'story-text', story.text));
        list.appendChild(card);
      }

      storiesSection.appendChild(list);
      main.appendChild(storiesSection);
    }

    // Optional Photos Section
    if (manifest.photos !== undefined && manifest.photos.length > 0) {
      const photosSection = el('section', 'archival-section');
      photosSection.appendChild(el('h2', 'section-eyebrow', 'Photographs'));
      const list = el('div', 'photos-list');

      for (const photo of manifest.photos) {
        const card = el('article', 'photo-card');
        const photoUrl = objectUrls.photoUrls[photo.id];
        if (photoUrl !== undefined) {
          const frame = el('div', 'photo-frame');
          const img = el('img', 'photo-img');
          img.src = photoUrl;
          img.alt = photo.people.trim().length > 0 ? photo.people : photo.date_display;
          frame.appendChild(img);
          card.appendChild(frame);
        }
        if (photo.date_display.trim().length > 0) {
          card.appendChild(el('p', 'photo-date', photo.date_display));
        }
        if (photo.people.trim().length > 0) {
          card.appendChild(el('h3', 'photo-people', photo.people));
        }
        if (photo.story.trim().length > 0) {
          card.appendChild(el('p', 'photo-story', photo.story));
        }
        list.appendChild(card);
      }

      photosSection.appendChild(list);
      main.appendChild(photosSection);
    }

    // Optional External Links Section
    if (manifest.links !== undefined && manifest.links.length > 0) {
      const linksSection = el('section', 'archival-section');
      linksSection.appendChild(el('h2', 'section-eyebrow', 'Family Links'));
      const list = el('ul', 'links-list');

      for (const link of manifest.links) {
        const item = el('li', 'link-item');
        const anchor = el('a', 'quiet-link', link.label);
        anchor.href = link.url;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        item.appendChild(anchor);
        item.appendChild(el('span', 'link-url-hint', link.url));
        list.appendChild(item);
      }

      linksSection.appendChild(list);
      main.appendChild(linksSection);
    }

    reader.appendChild(main);
    root.appendChild(reader);
  }

  function render(): void {
    clearRoot();
    const session = controller.getSession();
    if (session === null) {
      renderLockedView();
    } else {
      renderUnlockedView(session);
    }
  }

  render();

  const onPageHide = (): void => {
    controller.lockAndClearMemory();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onPageHide);
  }

  return {
    destroy: () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', onPageHide);
      }
      controller.lockAndClearMemory();
      clearRoot();
    },
  };
}

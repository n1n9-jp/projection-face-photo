class MapProjectionApp {
    constructor() {
        this.languageManager = new LanguageManager();
        this.projectionManager = new ProjectionManager();
        this.renderer = new Renderer(this.projectionManager, this.languageManager);
        this.inputHandler = new InputHandler(this.languageManager);
        this.uiControls = new UIControls(this.projectionManager, this.renderer, this.languageManager);
        this.sampleManager = new SampleManager(this.languageManager);

        this.isInitialized = false;
        this.sampleUIInitialized = false;
        this.selectedSampleKey = null;
        this.silentSampleFilename = null;
        this.requestedSampleFilename = null;
        this.isFullscreenActive = false;
        this.fullscreenElement = null;
        this.currentDataType = null;
        this.fullscreenChangeHandler = null;
        this.fullscreenHintTimeout = null;
    }

    async initialize() {
        try {
            console.log('Initializing Map Projection App...');
            
            this.languageManager.initialize();
            this.renderer.initialize();
            this.inputHandler.initialize();
            this.uiControls.initialize();
            this.uiControls.setFullscreenHandler(() => {
                this.toggleFullscreen();
            });
            this.uiControls.setFullscreenAvailability(false);
            this.setupFullscreenListeners();
            
            const webGLError = this.renderer.getWebGLError();
            if (!this.renderer.supportsWebGL()) {
                const messageKey = webGLError ? 'messages.webglInitFailed' : 'messages.webglNotSupported';
                const level = webGLError ? 'warning' : 'info';
                this.uiControls.showMessage(this.languageManager.t(messageKey), level);
            }

            this.setupSampleManager();

            this.setupEventHandlers();
            this.setupLanguageSwitcher();
            this.updateAllUIText();
            this.setupWebcamEventListeners();
            this.setupKeyboardShortcuts();
            this.loadSampleDataIfNeeded();
            
            this.isInitialized = true;
            console.log('App initialized successfully');
            
            this.showWelcomeMessage();
        } catch (error) {
            console.error('Initialization error:', error);
            this.showError(`${this.languageManager.t('messages.initFailed')}: ${error.message}`);
        }
    }

    setupLanguageSwitcher() {
        const languageSelect = document.getElementById('language-select');
        if (languageSelect) {
            languageSelect.value = this.languageManager.getCurrentLanguage();
            languageSelect.addEventListener('change', (event) => {
                this.languageManager.setLanguage(event.target.value);
            });

            this.languageManager.onLanguageChange(() => {
                this.updateAllUIText();
            });
        }
    }

    updateAllUIText() {
        document.title = this.languageManager.t('header.title');

        document.querySelectorAll('[data-i18n]').forEach(element => {
            const key = element.dataset.i18n;
            const translation = this.languageManager.t(key);
            if (typeof translation === 'string') {
                element.innerHTML = translation;
            }
        });
        
        // Update dynamic content
        this.uiControls.populateProjectionOptions();
        this.uiControls.updateProjectionInfo();
        this.renderer.redrawImageOverlay();
        this.setupSampleUI();
        this.syncWebcamButtonLabel();
        this.inputHandler.refreshFileInfoDisplay();
        if (this.inputHandler.availableCameras.length > 0) {
            this.inputHandler.populateCameraSelect();
        }

        const exportButton = document.getElementById('export-button');
        if (exportButton) {
            exportButton.textContent = this.languageManager.t('controlSection.exportImage');
        }
    }

    setupEventHandlers() {
        this.inputHandler.onDataLoaded((data) => {
            this.handleDataLoaded(data);
        });

        this.inputHandler.onError((error) => {
            this.uiControls.showMessage(`${this.languageManager.t('messages.inputError')} ${error}`, 'error');
        });

        this.inputHandler.onProgress((percentage) => {
            console.log(`Loading progress: ${percentage}%`);
        });

        window.addEventListener('resize', () => {
            this.handleWindowResize();
        });

        window.addEventListener('beforeunload', (event) => {
            // カメラを停止
            if (this.inputHandler.isWebcamActive()) {
                this.inputHandler.stopWebcam();
            }

            if (this.renderer.isRendering) {
                event.preventDefault();
                event.returnValue = this.languageManager.t('messages.leaveWhileRendering');
            }
        });
    }

    setupKeyboardShortcuts() {
        document.addEventListener('keydown', (event) => {
            if (this.isFullscreenActive) {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    this.hideFullscreenHint();
                    this.exitFullscreen();
                    return;
                }

                if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                    event.preventDefault();
                    this.hideFullscreenHint();
                    const direction = event.key === 'ArrowRight' ? 1 : -1;
                    this.cycleProjection(direction);
                    return;
                }
            }

            if (event.ctrlKey || event.metaKey) {
                switch (event.key) {
                    case 's':
                        event.preventDefault();
                        this.exportCurrentView();
                        break;
                    case 'o':
                        event.preventDefault();
                        document.getElementById('file-input').click();
                        break;
                }
            }

            if (this.isFormElementTarget(event.target)) {
                return;
            }

            if (event.key === 'r' || event.key === 'R') {
                if (!event.ctrlKey && !event.metaKey && !event.altKey) {
                    this.resetProjection();
                }
                return;
            }

            if (event.key === 'Escape') {
                this.clearData();
            }
        });
    }

    isFormElementTarget(target) {
        if (!target || typeof target.closest !== 'function') {
            return false;
        }
        return Boolean(target.closest('input, select, textarea, button, [contenteditable]:not([contenteditable="false"])'))
            || target.isContentEditable === true;
    }

    setupWebcamEventListeners() {
        const startCameraBtn = document.getElementById('start-camera-btn');
        const stopCameraBtn = document.getElementById('stop-camera-btn');
        const captureBtn = document.getElementById('capture-btn');
        const cameraSelect = document.getElementById('camera-select');

        if (startCameraBtn) {
            startCameraBtn.addEventListener('click', () => {
                this.startWebcam();
            });
        }

        if (stopCameraBtn) {
            stopCameraBtn.addEventListener('click', () => {
                this.stopWebcam();
            });
        }

        if (captureBtn) {
            captureBtn.addEventListener('click', () => {
                this.captureFromWebcam();
            });
        }

        if (cameraSelect) {
            cameraSelect.addEventListener('change', (event) => {
                // カメラが既に起動している場合は、新しいカメラで再起動
                if (this.inputHandler.isWebcamActive()) {
                    this.startWebcam();
                }
            });
        }
    }

    async startWebcam() {
        try {
            const cameraSelect = document.getElementById('camera-select');
            const cameraSelectGroup = document.getElementById('camera-select-group');
            const deviceId = cameraSelect ? cameraSelect.value : null;

            // カメラを起動（deviceIdがあればそれを使用、なければデフォルト）
            await this.inputHandler.initializeWebcam(deviceId || null);

            // カメラ一覧を取得（許可後なのでラベルが取得できる）
            const cameras = await this.inputHandler.enumerateCameras(false);

            // UI更新
            const webcamPreview = document.getElementById('webcam-preview');
            const startCameraBtn = document.getElementById('start-camera-btn');

            if (webcamPreview) {
                webcamPreview.style.display = 'block';
            }

            if (startCameraBtn) {
                this.syncWebcamButtonLabel();
            }

            // カメラが複数ある場合は選択UIを表示
            if (cameras.length > 1 && cameraSelectGroup) {
                cameraSelectGroup.style.display = 'block';
            }

            this.uiControls.showMessage(this.languageManager.t('messages.cameraStarted'), 'info');
        } catch (error) {
            console.error('Failed to start webcam:', error);
        }
    }

    stopWebcam() {
        this.inputHandler.stopWebcam();

        // UI更新
        const webcamPreview = document.getElementById('webcam-preview');
        const startCameraBtn = document.getElementById('start-camera-btn');
        const cameraSelectGroup = document.getElementById('camera-select-group');

        if (webcamPreview) {
            webcamPreview.style.display = 'none';
        }

        if (startCameraBtn) {
            this.syncWebcamButtonLabel();
        }

        if (cameraSelectGroup) {
            cameraSelectGroup.style.display = 'none';
        }

        this.uiControls.showMessage(this.languageManager.t('messages.cameraStopped'), 'info');
    }

    captureFromWebcam() {
        this.inputHandler.captureFromWebcam();
        this.uiControls.showMessage(this.languageManager.t('messages.photoCaptured'), 'info');
    }

    syncWebcamButtonLabel() {
        const startCameraBtn = document.getElementById('start-camera-btn');
        if (!startCameraBtn) {
            return;
        }

        const key = this.inputHandler.isWebcamActive()
            ? 'inputSection.webcam.restartCamera'
            : 'inputSection.webcam.startCamera';
        startCameraBtn.textContent = this.languageManager.t(key);
    }

    setupSampleManager() {
        this.sampleManager.onSampleLoaded((data) => {
            // 読み込み完了の順序が前後しても、最後に要求したサンプルだけを表示する
            if (data.filename !== this.requestedSampleFilename) {
                return;
            }
            this.handleDataLoaded(data);
        });

        this.sampleManager.onError((error) => {
            this.uiControls.showMessage(`${this.languageManager.t('messages.sampleLoadError')} ${error}`, 'error');
        });

        this.setupSampleUI();
    }

    setupSampleUI() {
        const geoJsonList = document.getElementById('sample-geojson-list');
        const imageList = document.getElementById('sample-image-list');
        const geoJsonContainer = document.getElementById('geojson-samples');
        const imageContainer = document.getElementById('image-samples');
        const inputTypeRadios = document.querySelectorAll('input[name="input-type"]');

        if (geoJsonContainer && imageContainer) {
            this.populateSampleItems('geojson', geoJsonContainer);
            this.populateSampleItems('images', imageContainer);
        }

        if (!this.sampleUIInitialized) {
            inputTypeRadios.forEach(radio => {
                radio.addEventListener('change', (event) => {
                    this.handleInputTypeChange(event.target.value);
                });
            });
            this.sampleUIInitialized = true;
        }

        const checkedRadio = document.querySelector('input[name="input-type"]:checked');
        const currentType = checkedRadio ? checkedRadio.value : this.inputHandler.currentInputType || 'image';
        this.handleInputTypeChange(currentType);
    }

    handleInputTypeChange(inputType) {
        const geoJsonList = document.getElementById('sample-geojson-list');
        const imageList = document.getElementById('sample-image-list');
        const fileInputArea = document.getElementById('file-input-area');
        const webcamArea = document.getElementById('webcam-area');
        const sampleSection = document.querySelector('.sample-section');

        const previousType = this.inputHandler.currentInputType;
        this.inputHandler.setInputType(inputType);

        // すべてを非表示にしてから必要なものを表示
        geoJsonList.style.display = 'none';
        imageList.style.display = 'none';
        fileInputArea.style.display = 'none';
        webcamArea.style.display = 'none';
        if (sampleSection) {
            sampleSection.style.display = 'block';
        }

        if (inputType === 'geojson') {
            geoJsonList.style.display = 'block';
            fileInputArea.style.display = 'block';
        } else if (inputType === 'image') {
            imageList.style.display = 'block';
            fileInputArea.style.display = 'block';
        } else if (inputType === 'webcam') {
            webcamArea.style.display = 'block';
            if (sampleSection) {
                sampleSection.style.display = 'none';
            }
            if (previousType !== 'webcam' && this.inputHandler.isWebcamActive()) {
                this.stopWebcam();
            }
        } else {
            fileInputArea.style.display = 'block';
        }
    }

    populateSampleItems(type, container) {
        const samples = this.sampleManager.getSamples(type);
        container.innerHTML = '';

        samples.forEach(sample => {
            const item = document.createElement('div');
            item.className = 'sample-item';
            item.innerHTML = `
                <div class="sample-item-name">${sample.name}</div>
                <div class="sample-item-description">${sample.description}</div>
            `;

            const sampleKey = `${type}:${sample.filename}`;
            if (sampleKey === this.selectedSampleKey) {
                item.classList.add('selected');
            }

            item.addEventListener('click', () => {
                this.selectedSampleKey = sampleKey;
                this.selectSampleItem(item);
                this.loadSample(type, sample.filename);
            });

            container.appendChild(item);
        });
    }

    selectSampleItem(selectedItem) {
        // すべてのサンプルアイテムから選択状態を削除
        document.querySelectorAll('.sample-item').forEach(item => {
            item.classList.remove('selected');
        });
        
        // 選択されたアイテムに選択状態を追加
        selectedItem.classList.add('selected');
    }

    clearSampleSelection() {
        this.selectedSampleKey = null;
        this.requestedSampleFilename = null;
        // すべてのサンプルアイテムから選択状態を削除
        document.querySelectorAll('.sample-item').forEach(item => {
            item.classList.remove('selected');
        });
    }

    async loadSample(type, filename, { silent = false } = {}) {
        this.requestedSampleFilename = filename;
        this.silentSampleFilename = silent ? filename : null;
        try {
            await this.sampleManager.loadSample(type, filename);
        } catch (error) {
            this.uiControls.showMessage(this.languageManager.t('messages.sampleLoadFailed'), 'error');
        }
    }

    async handleDataLoaded(data) {
        try {
            console.log('Data loaded:', data.type, data.filename);
            this.currentDataType = data.type;
            
            // サンプルからの読み込みでない場合は選択状態をクリア
            if (!data.isSample) {
                this.clearSampleSelection();
            }
            
            this.uiControls.enableControls();
            this.uiControls.updateUIForDataType(data.type);
            
            const rendered = await this.renderer.render(data);
            if (!rendered) {
                // 後から要求されたデータ、または消去操作で置き換わったため、このデータは表示されていない
                return;
            }

            if (!(data.isSample && data.filename === this.silentSampleFilename)) {
                this.uiControls.showMessage(
                    `${data.filename} ${this.languageManager.t('messages.dataLoaded')}`,
                    'info'
                );
            }

            this.addDataInfo(data);
            this.uiControls.applyDataLoadedAccordionState();
            this.updateFullscreenAvailability(data.type);
            
        } catch (error) {
            console.error('Render error:', error);
            this.uiControls.showMessage(`${this.languageManager.t('messages.renderError')} ${error.message}`, 'error');
        }
    }

    addDataInfo(data) {
        const dataInfoContainer = document.getElementById('data-info-content');
        if (!dataInfoContainer) {
            return;
        }

        dataInfoContainer.innerHTML = '';

        const infoContent = document.createElement('div');
        infoContent.className = 'data-details';

        const fileLabel = this.languageManager.t('infoSection.fileName');
        const typeLabel = this.languageManager.t('infoSection.dataType');
        const featureCountLabel = this.languageManager.t('infoSection.featureCount');
        const formatLabel = this.languageManager.t('infoSection.format');
        const sizeLabel = this.languageManager.t('infoSection.size');
        const ratioLabel = this.languageManager.t('infoSection.ratio');

        if (data.type === 'geojson') {
            const featureCount = data.data.type === 'FeatureCollection' 
                ? data.data.features.length 
                : 1;

            [
                [fileLabel, data.filename],
                [typeLabel, 'GeoJSON'],
                [featureCountLabel, featureCount],
                [formatLabel, data.data.type]
            ].forEach(([label, value]) => this.appendDataInfoRow(infoContent, label, value));
        } else if (data.type === 'image') {
            const imageTypeLabel = this.languageManager.t('infoSection.imageType');

            [
                [fileLabel, data.filename],
                [typeLabel, imageTypeLabel],
                [sizeLabel, `${data.width} × ${data.height}px`],
                [ratioLabel, (data.width / data.height).toFixed(2)]
            ].forEach(([label, value]) => this.appendDataInfoRow(infoContent, label, value));
        }

        dataInfoContainer.appendChild(infoContent);
    }

    appendDataInfoRow(container, label, value) {
        const row = document.createElement('p');
        const strong = document.createElement('strong');
        strong.textContent = label;
        row.appendChild(strong);
        row.appendChild(document.createTextNode(` ${value}`));
        container.appendChild(row);
    }

    loadSampleDataIfNeeded() {
        const urlParams = new URLSearchParams(window.location.search);
        const demo = urlParams.get('demo');
        
        if (demo === 'true') {
            console.log('Loading sample data for demo');
            setTimeout(() => {
                this.inputHandler.loadSampleData();
            }, 1000);
            return;
        }

        this.loadDefaultSample();
    }

    // ページを開いた直後に世界地図サンプルを選択状態で読み込む
    loadDefaultSample() {
        const type = 'images';
        const filename = 'world-map.jpg';
        const imageContainer = document.getElementById('image-samples');

        this.selectedSampleKey = `${type}:${filename}`;
        if (imageContainer) {
            this.populateSampleItems(type, imageContainer);
        }
        this.loadSample(type, filename, { silent: true });
    }

    showWelcomeMessage() {
        const hasVisited = localStorage.getItem('mapProjectionApp_visited');
        
        if (!hasVisited) {
            setTimeout(() => {
                this.uiControls.showMessage(
                    this.languageManager.t('messages.welcome'),
                    'info'
                );
                localStorage.setItem('mapProjectionApp_visited', 'true');
            }, 1000);
        }
    }

    updateFullscreenAvailability(dataType = null) {
        const targetType = dataType || this.currentDataType;
        const canUseFullscreen = targetType === 'image' && this.isFullscreenSupported();
        this.uiControls.setFullscreenAvailability(canUseFullscreen);
        if (!canUseFullscreen && this.isFullscreenActive) {
            this.exitFullscreen();
        }
    }

    toggleFullscreen() {
        if (this.isFullscreenActive) {
            this.exitFullscreen();
        } else {
            this.enterFullscreen();
        }
    }

    async enterFullscreen() {
        if (!this.isFullscreenSupported() || this.isFullscreenActive) {
            return;
        }

        const wrapper = document.querySelector('.canvas-wrapper');
        if (!wrapper) {
            return;
        }

        this.fullscreenElement = wrapper;
        try {
            const request = wrapper.requestFullscreen?.() ||
                wrapper.webkitRequestFullscreen?.() ||
                wrapper.mozRequestFullScreen?.() ||
                wrapper.msRequestFullscreen?.();
            if (request instanceof Promise) {
                await request;
            }
        } catch (error) {
            console.error('Failed to enter fullscreen:', error);
        }
    }

    async exitFullscreen() {
        this.hideFullscreenHint();
        const activeElement = this.getFullscreenElement();
        if (!activeElement) {
            this.isFullscreenActive = false;
            this.fullscreenElement = null;
            document.body.classList.remove('fullscreen-active');
            this.uiControls.setFullscreenState(false);
            return;
        }

        try {
            const exit = document.exitFullscreen?.() ||
                document.webkitExitFullscreen?.() ||
                document.mozCancelFullScreen?.() ||
                document.msExitFullscreen?.();
            if (exit instanceof Promise) {
                await exit;
            }
        } catch (error) {
            console.error('Failed to exit fullscreen:', error);
        }
    }

    setupFullscreenListeners() {
        if (typeof document === 'undefined') {
            return;
        }

        this.fullscreenChangeHandler = () => this.handleFullscreenChange();
        ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange']
            .forEach(eventName => {
                document.addEventListener(eventName, this.fullscreenChangeHandler);
            });
    }

    handleFullscreenChange() {
        const activeElement = this.getFullscreenElement();
        const isActive = Boolean(activeElement && this.fullscreenElement && activeElement === this.fullscreenElement);
        this.isFullscreenActive = isActive;
        document.body.classList.toggle('fullscreen-active', isActive);
        this.uiControls.setFullscreenState(isActive);

        if (!isActive) {
            this.fullscreenElement = null;
            this.hideFullscreenHint();
        } else {
            this.showFullscreenHint();
        }

        this.handleWindowResize();
    }

    getFullscreenElement() {
        if (typeof document === 'undefined') {
            return null;
        }

        return document.fullscreenElement ||
            document.webkitFullscreenElement ||
            document.mozFullScreenElement ||
            document.msFullscreenElement ||
            null;
    }

    isFullscreenSupported() {
        if (typeof document === 'undefined') {
            return false;
        }

        return Boolean(
            document.fullscreenEnabled ||
            document.webkitFullscreenEnabled ||
            document.mozFullScreenEnabled ||
            document.msFullscreenEnabled
        );
    }

    cycleProjection(direction) {
        const selector = document.getElementById('projection-select');
        if (!selector) {
            return;
        }

        const options = Array.from(selector.options).filter(option => !option.disabled);
        if (options.length === 0) {
            return;
        }

        const currentValue = this.projectionManager.currentProjection;
        let currentIndex = options.findIndex(option => option.value === currentValue);
        if (currentIndex === -1) {
            currentIndex = 0;
        }

        const nextIndex = (currentIndex + direction + options.length) % options.length;
        const nextValue = options[nextIndex].value;
        if (nextValue !== currentValue) {
            this.uiControls.setProjection(nextValue);
        }
    }

    showFullscreenHint() {
        const hint = document.getElementById('fullscreen-hint');
        if (!hint) {
            return;
        }
        hint.style.display = 'flex';
        if (this.fullscreenHintTimeout) {
            clearTimeout(this.fullscreenHintTimeout);
        }
        this.fullscreenHintTimeout = setTimeout(() => {
            this.hideFullscreenHint();
        }, 5000);
    }

    hideFullscreenHint() {
        if (this.fullscreenHintTimeout) {
            clearTimeout(this.fullscreenHintTimeout);
            this.fullscreenHintTimeout = null;
        }
        const hint = document.getElementById('fullscreen-hint');
        if (hint) {
            hint.style.display = 'none';
        }
    }

    resetProjection() {
        this.uiControls.resetControls();
        this.uiControls.showMessage(this.languageManager.t('messages.projectionReset'), 'info');
    }

    async exportCurrentView() {
        try {
            const dataURL = await this.renderer.exportImage();
            if (dataURL) {
                const success = await this.uiControls.saveImageFromDataURL(dataURL);
                if (success) {
                    this.uiControls.showMessage(this.languageManager.t('messages.imageExported'), 'info');
                } else {
                    this.uiControls.showMessage(this.languageManager.t('messages.exportFailed'), 'error');
                }
            }
        } catch (error) {
            console.error('Export shortcut failed:', error);
            this.uiControls.showMessage(this.languageManager.t('messages.exportFailed'), 'error');
        }
    }

    clearData() {
        if (this.isFullscreenActive) {
            this.exitFullscreen();
        }

        // Webカムを停止
        if (this.inputHandler.isWebcamActive()) {
            this.stopWebcam();
        }

        this.inputHandler.clearData();
        this.renderer.clear();
        this.uiControls.disableControls();
        this.uiControls.removeExportButton();
        this.clearSampleSelection();
        this.uiControls.resetDataInfo();
        this.uiControls.applyDataClearedAccordionState();
        this.currentDataType = null;
        this.updateFullscreenAvailability(null);

        this.uiControls.showMessage(this.languageManager.t('messages.dataCleared'), 'info');
    }

    handleWindowResize() {
        if (this.isFullscreenActive) {
            const fullscreenWidth = window.innerWidth;
            const fullscreenHeight = window.innerHeight;
            if (fullscreenWidth !== this.renderer.width || fullscreenHeight !== this.renderer.height) {
                this.renderer.setDimensions(fullscreenWidth, fullscreenHeight);
                
                if (this.renderer.currentData) {
                    this.renderer.updateProjection();
                }
            }
            return;
        }

        const container = document.querySelector('.canvas-container');
        if (!container) {
            return;
        }
        const containerRect = container.getBoundingClientRect();
        
        const maxWidth = Math.min(containerRect.width - 48, 800);
        const maxHeight = Math.min(window.innerHeight - 200, 600);
        
        if (maxWidth !== this.renderer.width || maxHeight !== this.renderer.height) {
            this.renderer.setDimensions(maxWidth, maxHeight);
            
            if (this.renderer.currentData) {
                this.renderer.updateProjection();
            }
        }
    }

    showError(message) {
        console.error(message);
        if (this.uiControls) {
            this.uiControls.showMessage(message, 'error');
        }
    }

    getAppInfo() {
        return {
            version: '1.0.0',
            initialized: this.isInitialized,
            currentProjection: this.projectionManager.currentProjection,
            hasData: this.inputHandler.hasData(),
            dataType: this.inputHandler.getDataType()
        };
    }

    setProjection(projectionName) {
        this.uiControls.setProjection(projectionName);
    }

    async loadFromURL(url, type = 'geojson') {
        try {
            const response = await fetch(url);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }

            if (type === 'geojson') {
                const data = await response.json();
                const mockData = {
                    type: 'geojson',
                    data: data,
                    filename: url.split('/').pop() || 'remote.geojson'
                };
                await this.handleDataLoaded(mockData);
            } else {
                throw new Error(this.languageManager.t('messages.urlImageUnsupported'));
            }
        } catch (error) {
            this.uiControls.showMessage(`${this.languageManager.t('messages.urlLoadFailed')} ${error.message}`, 'error');
        }
    }
}

let app;

document.addEventListener('DOMContentLoaded', async () => {
    try {
        app = new MapProjectionApp();
        await app.initialize();
        
        window.mapProjectionApp = app;
        
        console.log('Map Projection App ready!');
        console.log('Available commands:');
        console.log('- app.setProjection(name): 投影法を変更');
        console.log('- app.resetProjection(): 投影設定をリセット');
        console.log('- app.clearData(): データをクリア');
        console.log('- app.exportCurrentView(): 現在のビューをエクスポート');
        console.log('- app.getAppInfo(): アプリ情報を取得');
        console.log('- app.loadFromURL(url): URLからGeoJSONを読み込み');
        
    } catch (error) {
        console.error('Failed to initialize app:', error);
        let message = 'Failed to initialize the application. Please reload the page.';
        try {
            if (app && app.languageManager) {
                message = app.languageManager.t('messages.initFailedReload');
            }
        } catch (translationError) {
            // keep fallback
        }
        if (app && app.uiControls) {
            app.uiControls.showMessage(message, 'error');
        } else {
            const fallback = document.createElement('div');
            fallback.className = 'ui-message ui-message-error';
            fallback.textContent = message;
            fallback.style.cssText = 'position:fixed;top:80px;right:20px;background:#ff6b6b;color:#fff;padding:12px 20px;border-radius:5px;z-index:1000;';
            document.body.appendChild(fallback);
        }
    }
});

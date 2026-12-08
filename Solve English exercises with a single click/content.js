function dispatchReactEvent(element, eventType) {
    let event = new Event(eventType, { bubbles: true });
    element.dispatchEvent(event);
}

// Giả lập sự kiện kéo thả HTML5
function simulateDragAndDrop(sourceElement, targetElement) {
    const dataTransfer = new DataTransfer();
    ['dragstart', 'drag', 'dragenter', 'dragover', 'drop', 'dragend'].forEach(evt => {
        let e = new DragEvent(evt, { bubbles: true, cancelable: true, dataTransfer });
        (evt === 'dragstart' || evt === 'drag' || evt === 'dragend' ? sourceElement : targetElement).dispatchEvent(e);
    });
}

// Giả lập sự kiện vẽ đường nối / click / kéo chuột (cho dạng bài Matching)
function simulateMatchConnection(source, target) {
    let sHandle = source.querySelector('.endpoint, .jsplumb-endpoint, [class*="handle"]') || source;
    let tHandle = target.querySelector('.endpoint, .jsplumb-endpoint, [class*="handle"]') || target;

    // Cơ chế 1: Nền tảng dùng Click để nối (chọn vế trái, chọn vế phải)
    sHandle.click();
    tHandle.click();

    // Cơ chế 2: HTML5 Drag & Drop thông thường
    simulateDragAndDrop(sHandle, tHandle);

    // Cơ chế 3: JS Line Draw
    let rect = tHandle.getBoundingClientRect();
    let tX = rect.left + rect.width / 2;
    let tY = rect.top + rect.height / 2;

    ['mousedown', 'pointerdown'].forEach(evt => {
        sHandle.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, view: window }));
    });

    ['mousemove', 'pointermove'].forEach(evt => {
        document.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, view: window, clientX: tX, clientY: tY }));
    });

    ['mouseup', 'pointerup'].forEach(evt => {
        tHandle.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, view: window, clientX: tX, clientY: tY }));
    });
}

// Tìm phần tử DOM dựa trên nội dung Text (dùng cho bài Matching)
function findElementByTextMatches(context, text) {
    let textLower = text.toLowerCase().trim();
    let elements = Array.from(context.querySelectorAll('*'));
    let bestMatch = null;
    
    for (let el of elements) {
        if (el.children.length <= 2 && el.innerText) {
            let elText = el.innerText.toLowerCase().trim();
            if (elText === textLower || elText.includes(textLower) || textLower.includes(elText)) {
                let interactiveParent = el.closest('.match-item, li, .draggable, .droppable, [id^="match"]');
                bestMatch = interactiveParent || el;
                if (elText === textLower) break;
            }
        }
    }
    return bestMatch;
}

// Hàm mở hộp thoại nhập / đổi API Key
async function promptAndSaveApiKey(isChanging = false) {
    return new Promise((resolve) => {
        chrome.storage.local.get(['geminiApiKey'], function(result) {
            let currentKey = result.geminiApiKey || "";
            let maskedKey = currentKey ? `${currentKey.slice(0, 6)}...${currentKey.slice(-4)}` : "Chưa có";
            let message = isChanging 
                ? `API Key hiện tại: ${maskedKey}\nNhập API Key Gemini mới của bạn:`
                : "Vui lòng nhập API Key của Google Gemini để tiện ích giải bài:";
            
            let newKey = prompt(message, currentKey);
            if (newKey !== null && newKey.trim() !== "") {
                let cleanKey = newKey.trim();
                chrome.storage.local.set({ geminiApiKey: cleanKey }, () => {
                    if (isChanging) {
                        alert("✅ Đã cập nhật API Key mới thành công!");
                    }
                    resolve(cleanKey);
                });
            } else {
                if (!isChanging && !currentKey) {
                    alert("Bạn cần cung cấp API Key để sử dụng tính năng AI!");
                }
                resolve(currentKey || null);
            }
        });
    });
}

async function getApiKey() {
    return new Promise((resolve) => {
        chrome.storage.local.get(['geminiApiKey'], async function(result) {
            if (result.geminiApiKey) {
                resolve(result.geminiApiKey);
            } else {
                let key = await promptAndSaveApiKey(false);
                resolve(key);
            }
        });
    });
}

// Tìm và tải file Audio từ trang web, chuyển thành Base64
async function getAudioData(contextNode) {
    let audioEl = contextNode.querySelector('audio source, audio');
    if (!audioEl) return null;
    let url = audioEl.src || audioEl.getAttribute('src');
    if (!url) return null;
    
    let mimeType = audioEl.type || 'audio/mp3';
    if (url.endsWith('.ogg')) mimeType = 'audio/ogg';
    if (url.endsWith('.wav')) mimeType = 'audio/wav';
    
    try {
        console.log("Đang tải file âm thanh từ bài học:", url);
        let res = await fetch(url);
        let blob = await res.blob();
        if (blob.type) mimeType = blob.type;
        
        return new Promise((resolve, reject) => {
            let reader = new FileReader();
            reader.onloadend = () => {
                let base64data = reader.result.split(',')[1];
                resolve({ mimeType: mimeType, data: base64data });
            };
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    } catch (e) {
        console.error("Không thể tải audio tự động (có thể do lỗi CORS):", e);
        return null;
    }
}

// Cập nhật hàm gọi API để hỗ trợ truyền Payload Audio
async function fetchGeminiAPI(promptText, apiKey, modelName, audioData = null) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;
    let parts = [{ text: promptText }];
    
    if (audioData) {
        parts.push({
            inlineData: {
                mimeType: audioData.mimeType,
                data: audioData.data
            }
        });
    }

    return await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: parts }] })
    });
}

async function solveWithAI(promptText, apiKey, audioData) {
    try {
        const modelsToTry = ["gemini-2.0-flash", "gemini-2.5-flash", "gemini-1.5-flash", "gemini-3-flash-preview"];
        for (let model of modelsToTry) {
            console.log(`Đang thử gọi AI với model: ${model}...`);
            let response = await fetchGeminiAPI(promptText, apiKey, model, audioData);
            let data = await response.json();
            
            if (response.ok) {
                console.log(`✅ Thành công với model: ${model}`);
                return { success: true, text: data.candidates[0].content.parts[0].text.trim() };
            }
            if (response.status === 429) {
                console.warn(`⚠️ Model ${model} đã hết quota (429).`);
                return { success: false, errorType: "QUOTA_EXCEEDED", message: "API Key hiện tại đã hết hạn mức (Quota/Token)! Hãy bấm nút '🔑 Đổi API' để nhập key khác." };
            }
            if (response.status === 400 || response.status === 403) {
                return { success: false, errorType: "INVALID_KEY", message: "API Key không hợp lệ hoặc bị từ chối quyền! Hãy bấm nút '🔑 Đổi API' để kiểm tra lại." };
            }
            if (response.status !== 404) {
                console.error("Lỗi API từ Google:", data);
            }
        }
    } catch (error) { 
        console.error("Lỗi Fetch/Network:", error); 
        return { success: false, errorType: "NETWORK", message: "Lỗi kết nối mạng đến Google Gemini!" }; 
    }
    return { success: false, errorType: "UNKNOWN", message: "Không thể gọi được model nào. Hãy thử đổi API Key khác!" };
}

async function autoSolveMEL() {
    let contextNode = document.querySelector('.exercise-container') || document.querySelector('.activity-container') || document.querySelector('.content-area') || document.body;
    let apiKey = await getApiKey();
    if (!apiKey) return;

    console.log("Đang phân tích DOM và Tokenize...");

    // 1. Tải Audio Data (nếu có)
    let audioData = await getAudioData(contextNode);
    if (audioData) {
        console.log("🎶 Đã lấy được dữ liệu âm thanh, chuẩn bị gửi cho AI để nghe.");
    }

    // 2. Phân tích DOM và Tokenize mở rộng
    let clone = contextNode.cloneNode(true);
    let elementsMap = [];
    
    let interactives = contextNode.querySelectorAll('input[type="text"], input[type="radio"], input[type="checkbox"], select, textarea, [contenteditable="true"], .drop-zone, [data-droptarget], .blank, .gap, .draggable-drop-zone');
    let cloneInteractives = clone.querySelectorAll('input[type="text"], input[type="radio"], input[type="checkbox"], select, textarea, [contenteditable="true"], .drop-zone, [data-droptarget], .blank, .gap, .draggable-drop-zone');

    cloneInteractives.forEach((el, index) => {
        let tokenId = `BLANK_${index}`;
        let replacement = document.createElement('span');
        let tagName = el.tagName.toLowerCase();
        let isRadioOrCheck = tagName === 'input' && (el.type === 'radio' || el.type === 'checkbox');
        
        if (tagName === 'select') {
            let options = Array.from(el.querySelectorAll('option')).map(o => o.innerText.trim()).filter(o => o);
            replacement.innerText = `[[${tokenId} (Choices: ${options.join(' | ')})]]`;
        } 
        else if (isRadioOrCheck) {
            let labelText = el.value || "";
            let parentLabel = el.closest('label');
            if (parentLabel) {
                labelText = parentLabel.innerText.trim();
            } else if (el.nextSibling && el.nextSibling.nodeType === Node.TEXT_NODE) {
                labelText = el.nextSibling.textContent.trim();
            } else if (el.parentElement) {
                labelText = el.parentElement.innerText.trim() || labelText;
            }
            replacement.innerText = `[[${tokenId} (Option: ${labelText})]]`;
        } 
        else {
            replacement.innerText = `[[${tokenId}]]`;
        }
        
        elementsMap.push({
            id: tokenId,
            realElement: interactives[index],
            tagName: tagName,
            isRadioOrCheck: isRadioOrCheck,
            isContentEditable: el.hasAttribute('contenteditable'),
            isDropZone: el.classList.contains('drop-zone') || el.hasAttribute('data-droptarget') || el.classList.contains('blank') || el.classList.contains('gap')
        });
        
        if (el.parentNode) el.parentNode.replaceChild(replacement, el);
    });

    let draggableItems = Array.from(document.querySelectorAll('[draggable="true"], .draggable-item')).map(el => {
        return { text: el.innerText.trim(), element: el };
    });
    let draggableText = draggableItems.length > 0 ? `\nCác từ có sẵn để điền/kéo thả: ${draggableItems.map(d => d.text).join(', ')}` : '';
    
    let exerciseText = clone.innerText.replace(/\s+/g, ' ').trim();

    // 3. Xây dựng Prompt
    let aiPrompt = `Bạn là chuyên gia giải bài tập tiếng Anh hệ Speakout/Pearson. Hãy giải bài tập dưới đây.
Bài tập đã được mã hóa các chỗ trống, vùng tương tác thành [[BLANK_0]], [[BLANK_1]], v.v.
${audioData ? "\n⚠️ BÀI TẬP NÀY CÓ FILE ÂM THANH KÈM THEO. HÃY NGHE KỸ FILE ÂM THANH VỪA ĐƯỢC CUNG CẤP ĐỂ TÌM ĐÁP ÁN NHÉ." : ""}
${draggableText}

NỘI DUNG BÀI TẬP:
${exerciseText}

YÊU CẦU BẮT BUỘC TRẢ VỀ DUY NHẤT CHUỖI JSON HỢP LỆ THEO CÁC RULE SAU:
1. BÀI ĐIỀN TỪ / TRẮC NGHIỆM: Key là ID của chỗ trống (ví dụ: "BLANK_0"), Value là đáp án cần điền. Nếu là trắc nghiệm Radio, trả về Value "true" cho Option đúng.
2. VỚI BÀI THÊM DẤU CÂU/SỬA LỖI: Trả về đoạn văn đã sửa vào Value, hoặc điền dấu câu/chuỗi rỗng "" vào các BLANK giữa chữ.
3. BÀI KÉO THẢ VÀO NHÓM: Điền danh sách từ vào BLANK đại diện cho nhóm (cách nhau bằng dấu phẩy).
4. BÀI NỐI ĐÁP ÁN (MATCHING): Nếu bài yêu cầu nối 2 vế / 2 cột với nhau, HÃY TẠO RIÊNG MỘT KEY TRONG JSON TÊN LÀ "MATCHING_PAIRS". 
   - Giá trị của "MATCHING_PAIRS" là một Object chứa các cặp nối.
   - Key là text đầy đủ ở vế trái, Value là text đầy đủ ở vế phải tương ứng.
   - BẮT BUỘC: Text phải copy nguyên bản, chính xác 100% từng chữ từ "NỘI DUNG BÀI TẬP" để script quét ra DOM element.`;

    let aiResult = await solveWithAI(aiPrompt, apiKey, audioData);
    if (!aiResult || !aiResult.success) { 
        alert(aiResult ? aiResult.message : "Lỗi kết nối AI!"); 
        return; 
    }

    let aiResponse = aiResult.text;

    // 4. Xử lý kết quả trả về và tiêm vào DOM
    try {
        let jsonMatch = aiResponse.match(/\{[\s\S]*\}/);
        if (!jsonMatch) throw new Error("AI không trả về JSON hợp lệ");
        
        let answers = JSON.parse(jsonMatch[0]);
        console.log("Dữ liệu AI trả về:", answers);

        // XỬ LÝ: BÀI NỐI ĐÁP ÁN (MATCHING)
        if (answers.MATCHING_PAIRS) {
            console.log("Phát hiện dạng bài Nối (Matching). Đang tiến hành ghép nối DOM...");
            for (const [leftText, rightText] of Object.entries(answers.MATCHING_PAIRS)) {
                let leftEl = findElementByTextMatches(contextNode, leftText);
                let rightEl = findElementByTextMatches(contextNode, rightText);
                
                if (leftEl && rightEl) {
                    console.log(`✅ Nối thành công: "${leftText}" <---> "${rightText}"`);
                    simulateMatchConnection(leftEl, rightEl);
                } else {
                    console.warn(`❌ Không tìm thấy tọa độ/phần tử để nối cho cặp: "${leftText}" <---> "${rightText}"`);
                }
            }
        }

        // XỬ LÝ: CÁC DẠNG BÀI BLANK_ THÔNG THƯỜNG
        elementsMap.forEach(mapObj => {
            let answer = answers[mapObj.id];
            if (answer !== undefined && answer !== null) {
                let el = mapObj.realElement;
                
                if (mapObj.tagName === 'input' && !mapObj.isRadioOrCheck || mapObj.tagName === 'textarea') {
                    el.value = answer;
                    dispatchReactEvent(el, 'input');
                    dispatchReactEvent(el, 'change');
                } 
                else if (mapObj.isContentEditable) {
                    el.innerText = answer;
                    dispatchReactEvent(el, 'input');
                    dispatchReactEvent(el, 'blur');
                }
                else if (mapObj.tagName === 'select') {
                    let targetOption = Array.from(el.options).find(opt => opt.text.toLowerCase().includes(String(answer).toLowerCase()));
                    if (targetOption) {
                        el.value = targetOption.value;
                        dispatchReactEvent(el, 'change');
                    }
                }
                else if (mapObj.isRadioOrCheck) {
                    let isCorrect = answer === true || String(answer).toLowerCase() === 'true' || answer === 1;
                    if (isCorrect) {
                        el.checked = true;
                        el.click(); 
                        dispatchReactEvent(el, 'change');
                    }
                }
                else if (mapObj.isDropZone) {
                    let words = String(answer).split(',').map(w => w.trim());
                    words.forEach(word => {
                        let dragItem = draggableItems.find(d => d.text.toLowerCase() === word.toLowerCase());
                        if (dragItem) {
                            simulateDragAndDrop(dragItem.element, el);
                        }
                    });
                    if(el.innerText.trim() === "") {
                        el.innerText = answer;
                        dispatchReactEvent(el, 'input');
                    }
                }
            }
        });

        // Kích hoạt nút Submit tự động (nếu có)
        setTimeout(() => {
            const submitBtn = document.querySelector('button.submit-button, .submit-btn, [data-qa="submit-button"]'); 
            if (submitBtn) submitBtn.click();
        }, 2500);

    } catch (e) {
        console.error("Lỗi Parsing hoặc tiêm dữ liệu:", e);
        console.log("Raw Response:", aiResponse);
        alert("Lỗi xử lý định dạng. Mở F12 Console để xem chi tiết.");
    }
}

window.addEventListener('load', () => {
    // Tránh chèn trùng nút nếu script chạy lại trong iframe
    if (document.getElementById('mel-ai-control-panel')) return;

    let container = document.createElement("div");
    container.id = "mel-ai-control-panel";
    container.style.cssText = "position:fixed;bottom:20px;right:20px;z-index:999999;display:flex;gap:8px;align-items:center;";

    // Nút Đổi API Key
    let apiBtn = document.createElement("button");
    apiBtn.innerText = "🔑 Đổi API";
    apiBtn.title = "Thay đổi Google Gemini API Key";
    apiBtn.style.cssText = "padding:12px 14px;background:#6c757d;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:bold;box-shadow:0 4px 6px rgba(0,0,0,0.2);transition:0.3s;font-size:13px;";
    apiBtn.onmouseover = () => apiBtn.style.background = "#5a6268";
    apiBtn.onmouseout = () => apiBtn.style.background = "#6c757d";
    apiBtn.onclick = async () => {
        await promptAndSaveApiKey(true);
    };

    // Nút Auto Solve chính
    let btn = document.createElement("button");
    btn.innerText = "🤖 Auto Solve (v8.1)";
    btn.style.cssText = "padding:12px 18px;background:#17a2b8;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:bold;box-shadow:0 4px 6px rgba(0,0,0,0.2);transition:0.3s;font-size:13px;";
    
    btn.onmouseover = () => btn.style.background = "#138496";
    btn.onmouseout = () => btn.style.background = "#17a2b8";
    
    btn.onclick = async () => {
        let originalText = btn.innerText;
        btn.innerText = "⏳ Đang giải bài...";
        btn.style.background = "#fd7e14";
        await autoSolveMEL();
        btn.innerText = "✅ Xong!";
        btn.style.background = "#28a745";
        setTimeout(() => {
            btn.innerText = originalText;
            btn.style.background = "#17a2b8";
        }, 3000);
    };

    container.appendChild(apiBtn);
    container.appendChild(btn);
    document.body.appendChild(container);
});
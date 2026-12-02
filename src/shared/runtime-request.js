(function (root) {
  function sendRuntimeRequest(runtime, message, defaultError = '请求失败') {
    return new Promise((resolve, reject) => {
      runtime.sendMessage(message, response => {
        const transportError = runtime.lastError;
        if (transportError || !response?.success) {
          const detail = transportError ? transportError.message : response?.error;
          reject(new Error(detail || defaultError));
          return;
        }
        resolve(response);
      });
    });
  }

  if (typeof module === 'object' && module.exports) module.exports = sendRuntimeRequest;
  else root.PromptPocketRuntimeRequest = sendRuntimeRequest;
})(globalThis);

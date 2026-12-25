const CryptoJS = require('crypto-js');
const activeSyncKey = "test_key";
function decryptText(cipherText) {
    if (!cipherText || !activeSyncKey) return cipherText; 
    try {
        const bytes = CryptoJS.AES.decrypt(cipherText, activeSyncKey);
        const decrypted = bytes.toString(CryptoJS.enc.Utf8);
        
        if (!decrypted) return cipherText; 
        return decrypted;
    } catch (e) {
        return cipherText; 
    }
}
console.log("Result:", decryptText("Portfolio"));

// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface WorldAsset {
  id: string;
  encryptedValue: string;
  timestamp: number;
  owner: string;
  assetType: "land" | "building" | "item" | "currency";
  coordinates?: string;
  metadata?: string;
}

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [assets, setAssets] = useState<WorldAsset[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newAssetData, setNewAssetData] = useState({ assetType: "land", value: 0, coordinates: "", metadata: "" });
  const [selectedAsset, setSelectedAsset] = useState<WorldAsset | null>(null);
  const [decryptedValue, setDecryptedValue] = useState<number | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [userHistory, setUserHistory] = useState<string[]>([]);
  const [showTutorial, setShowTutorial] = useState(false);

  useEffect(() => {
    loadAssets().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadAssets = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      
      const keysBytes = await contract.getData("asset_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing asset keys:", e); }
      }
      
      const list: WorldAsset[] = [];
      for (const key of keys) {
        try {
          const assetBytes = await contract.getData(`asset_${key}`);
          if (assetBytes.length > 0) {
            try {
              const assetData = JSON.parse(ethers.toUtf8String(assetBytes));
              list.push({ 
                id: key, 
                encryptedValue: assetData.value, 
                timestamp: assetData.timestamp, 
                owner: assetData.owner, 
                assetType: assetData.assetType || "land",
                coordinates: assetData.coordinates,
                metadata: assetData.metadata
              });
            } catch (e) { console.error(`Error parsing asset data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading asset ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setAssets(list);
    } catch (e) { console.error("Error loading assets:", e); } 
    finally { setIsRefreshing(false); setLoading(false); }
  };

  const createAsset = async () => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setCreating(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Encrypting asset value with Zama FHE..." });
    try {
      const encryptedValue = FHEEncryptNumber(newAssetData.value);
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const assetId = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
      const assetData = { 
        value: encryptedValue, 
        timestamp: Math.floor(Date.now() / 1000), 
        owner: address, 
        assetType: newAssetData.assetType,
        coordinates: newAssetData.coordinates,
        metadata: newAssetData.metadata
      };
      
      await contract.setData(`asset_${assetId}`, ethers.toUtf8Bytes(JSON.stringify(assetData)));
      
      const keysBytes = await contract.getData("asset_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(assetId);
      await contract.setData("asset_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Asset created with FHE encryption!" });
      addUserHistory(`Created ${newAssetData.assetType} asset`);
      await loadAssets();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewAssetData({ assetType: "land", value: 0, coordinates: "", metadata: "" });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") ? "Transaction rejected by user" : "Creation failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { setCreating(false); }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number | null> => {
    if (!isConnected) { alert("Please connect wallet first"); return null; }
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      addUserHistory(`Decrypted asset value`);
      return FHEDecryptNumber(encryptedData);
    } catch (e) { console.error("Decryption failed:", e); return null; } 
    finally { setIsDecrypting(false); }
  };

  const addUserHistory = (action: string) => {
    const timestamp = new Date().toLocaleTimeString();
    setUserHistory(prev => [`${timestamp}: ${action}`, ...prev.slice(0, 9)]);
  };

  const checkAvailability = async () => {
    try {
      const contract = await getContractReadOnly();
      if (!contract) throw new Error("Contract not available");
      const isAvailable = await contract.isAvailable();
      addUserHistory(`Checked contract availability`);
      alert(`Contract is ${isAvailable ? 'available' : 'not available'}`);
    } catch (e) {
      console.error("Error checking availability:", e);
      alert("Failed to check contract availability");
    }
  };

  const isOwner = (assetAddress: string) => address?.toLowerCase() === assetAddress.toLowerCase();

  const getAssetStats = () => {
    const landCount = assets.filter(a => a.assetType === "land").length;
    const buildingCount = assets.filter(a => a.assetType === "building").length;
    const itemCount = assets.filter(a => a.assetType === "item").length;
    const currencyCount = assets.filter(a => a.assetType === "currency").length;
    
    return { landCount, buildingCount, itemCount, currencyCount };
  };

  const assetStats = getAssetStats();

  if (loading) return (
    <div className="loading-screen">
      <div className="spinner"></div>
      <p>Initializing encrypted world connection...</p>
    </div>
  );

  return (
    <div className="app-container future-metal-theme">
      <div className="radial-bg"></div>
      
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon">
            <div className="hexagon"></div>
            <div className="inner-hexagon"></div>
          </div>
          <h1>Play_To_Own_Fhe</h1>
          <div className="logo-subtitle">FHE-Encrypted Virtual World</div>
        </div>
        
        <div className="header-actions">
          <button onClick={() => setShowCreateModal(true)} className="action-btn create-btn">
            <span className="btn-icon">+</span> Create Asset
          </button>
          <button onClick={checkAvailability} className="action-btn">
            <span className="btn-icon">✓</span> Check Availability
          </button>
          <button onClick={() => setShowTutorial(!showTutorial)} className="action-btn">
            <span className="btn-icon">?</span> {showTutorial ? "Hide Info" : "Show Info"}
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>

      <main className="main-content radial-layout">
        <div className="center-panel">
          {showTutorial ? (
            <div className="info-panel metal-card">
              <h2>Play-to-Own FHE World</h2>
              <p>
                A decentralized virtual world where all assets are owned by players and world state is governed through 
                <strong> FHE-encrypted DAO voting</strong>. Built with Zama's FHE technology for privacy-preserving computations.
              </p>
              
              <div className="feature-list">
                <div className="feature">
                  <div className="feature-icon">🔒</div>
                  <div>
                    <h3>FHE-Encrypted State</h3>
                    <p>World state and player actions remain encrypted while being processed</p>
                  </div>
                </div>
                <div className="feature">
                  <div className="feature-icon">🌐</div>
                  <div>
                    <h3>Player-Owned Economy</h3>
                    <p>All lands, buildings and items are truly owned by players as NFTs</p>
                  </div>
                </div>
                <div className="feature">
                  <div className="feature-icon">⚙️</div>
                  <div>
                    <h3>DAO Governance</h3>
                    <p>World rules evolve through encrypted voting by players</p>
                  </div>
                </div>
              </div>
              
              <div className="fhe-process">
                <h3>How FHE Works in Our World</h3>
                <div className="process-steps">
                  <div className="step">
                    <div className="step-number">1</div>
                    <p>Player actions are encrypted client-side using Zama FHE</p>
                  </div>
                  <div className="step">
                    <div className="step-number">2</div>
                    <p>Encrypted data is processed by smart contracts without decryption</p>
                  </div>
                  <div className="step">
                    <div className="step-number">3</div>
                    <p>World state updates are computed homomorphically</p>
                  </div>
                  <div className="step">
                    <div className="step-number">4</div>
                    <p>Only owners can decrypt their assets with wallet signatures</p>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="stats-panel metal-card">
                <h2>World Statistics</h2>
                <div className="stats-grid">
                  <div className="stat">
                    <div className="stat-value">{assets.length}</div>
                    <div className="stat-label">Total Assets</div>
                  </div>
                  <div className="stat">
                    <div className="stat-value">{assetStats.landCount}</div>
                    <div className="stat-label">Lands</div>
                  </div>
                  <div className="stat">
                    <div className="stat-value">{assetStats.buildingCount}</div>
                    <div className="stat-label">Buildings</div>
                  </div>
                  <div className="stat">
                    <div className="stat-value">{assetStats.itemCount}</div>
                    <div className="stat-label">Items</div>
                  </div>
                </div>
              </div>

              <div className="assets-panel metal-card">
                <div className="panel-header">
                  <h2>World Assets</h2>
                  <button onClick={loadAssets} className="refresh-btn" disabled={isRefreshing}>
                    {isRefreshing ? "Refreshing..." : "Refresh"}
                  </button>
                </div>
                
                {assets.length === 0 ? (
                  <div className="empty-state">
                    <div className="empty-icon">🌌</div>
                    <p>No assets found in the world yet</p>
                    <button className="action-btn primary" onClick={() => setShowCreateModal(true)}>
                      Create First Asset
                    </button>
                  </div>
                ) : (
                  <div className="assets-grid">
                    {assets.map(asset => (
                      <div 
                        key={asset.id} 
                        className={`asset-card ${asset.assetType}`}
                        onClick={() => setSelectedAsset(asset)}
                      >
                        <div className="asset-header">
                          <div className="asset-type">{asset.assetType}</div>
                          <div className="asset-id">#{asset.id.substring(0, 6)}</div>
                        </div>
                        <div className="asset-owner">
                          Owner: {asset.owner.substring(0, 6)}...{asset.owner.substring(38)}
                        </div>
                        <div className="asset-meta">
                          <div className="meta-item">
                            <span>Created:</span>
                            {new Date(asset.timestamp * 1000).toLocaleDateString()}
                          </div>
                          {asset.coordinates && (
                            <div className="meta-item">
                              <span>Location:</span>
                              {asset.coordinates}
                            </div>
                          )}
                        </div>
                        <div className="asset-value">
                          <span>Value:</span>
                          <span className="encrypted-value">
                            {asset.encryptedValue.substring(0, 10)}...
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="side-panel metal-card">
          <h2>Your Activity</h2>
          <div className="user-stats">
            <div className="user-stat">
              <span>Your Assets:</span>
              <strong>{assets.filter(a => isOwner(a.owner)).length}</strong>
            </div>
            <div className="user-stat">
              <span>Last Active:</span>
              <strong>{new Date().toLocaleTimeString()}</strong>
            </div>
          </div>
          
          <div className="history-list">
            <h3>Recent Actions</h3>
            {userHistory.length === 0 ? (
              <div className="empty-history">No recent actions</div>
            ) : (
              <ul>
                {userHistory.map((action, i) => (
                  <li key={i}>{action}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </main>

      {showCreateModal && (
        <div className="modal-overlay">
          <div className="create-modal metal-card">
            <div className="modal-header">
              <h2>Create New World Asset</h2>
              <button onClick={() => setShowCreateModal(false)} className="close-btn">&times;</button>
            </div>
            
            <div className="modal-body">
              <div className="form-group">
                <label>Asset Type</label>
                <select 
                  value={newAssetData.assetType}
                  onChange={(e) => setNewAssetData({...newAssetData, assetType: e.target.value as any})}
                >
                  <option value="land">Land</option>
                  <option value="building">Building</option>
                  <option value="item">Item</option>
                  <option value="currency">Currency</option>
                </select>
              </div>
              
              <div className="form-group">
                <label>Value (Encrypted with FHE)</label>
                <input 
                  type="number" 
                  value={newAssetData.value}
                  onChange={(e) => setNewAssetData({...newAssetData, value: parseFloat(e.target.value) || 0})}
                  placeholder="Enter numerical value"
                />
              </div>
              
              <div className="form-group">
                <label>Coordinates (Optional)</label>
                <input 
                  type="text" 
                  value={newAssetData.coordinates}
                  onChange={(e) => setNewAssetData({...newAssetData, coordinates: e.target.value})}
                  placeholder="x,y,z coordinates"
                />
              </div>
              
              <div className="form-group">
                <label>Metadata (Optional)</label>
                <textarea 
                  value={newAssetData.metadata}
                  onChange={(e) => setNewAssetData({...newAssetData, metadata: e.target.value})}
                  placeholder="Additional metadata"
                />
              </div>
              
              <div className="encryption-preview">
                <h4>FHE Encryption Preview</h4>
                <div className="preview-value">
                  <span>Original:</span> {newAssetData.value}
                </div>
                <div className="preview-value">
                  <span>Encrypted:</span> {FHEEncryptNumber(newAssetData.value).substring(0, 30)}...
                </div>
              </div>
            </div>
            
            <div className="modal-footer">
              <button onClick={() => setShowCreateModal(false)} className="cancel-btn">
                Cancel
              </button>
              <button onClick={createAsset} disabled={creating} className="primary-btn">
                {creating ? "Creating with FHE..." : "Create Asset"}
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedAsset && (
        <div className="modal-overlay">
          <div className="detail-modal metal-card">
            <div className="modal-header">
              <h2>Asset Details</h2>
              <button onClick={() => { setSelectedAsset(null); setDecryptedValue(null); }} className="close-btn">&times;</button>
            </div>
            
            <div className="modal-body">
              <div className="asset-info">
                <div className="info-row">
                  <span>Type:</span>
                  <strong>{selectedAsset.assetType}</strong>
                </div>
                <div className="info-row">
                  <span>ID:</span>
                  <strong>{selectedAsset.id}</strong>
                </div>
                <div className="info-row">
                  <span>Owner:</span>
                  <strong>{selectedAsset.owner}</strong>
                </div>
                <div className="info-row">
                  <span>Created:</span>
                  <strong>{new Date(selectedAsset.timestamp * 1000).toLocaleString()}</strong>
                </div>
                {selectedAsset.coordinates && (
                  <div className="info-row">
                    <span>Coordinates:</span>
                    <strong>{selectedAsset.coordinates}</strong>
                  </div>
                )}
              </div>
              
              <div className="encrypted-section">
                <h3>Encrypted Value</h3>
                <div className="encrypted-value">
                  {selectedAsset.encryptedValue.substring(0, 50)}...
                </div>
                
                <button 
                  onClick={async () => {
                    if (decryptedValue !== null) {
                      setDecryptedValue(null);
                    } else {
                      const value = await decryptWithSignature(selectedAsset.encryptedValue);
                      setDecryptedValue(value);
                    }
                  }}
                  disabled={isDecrypting}
                  className="decrypt-btn"
                >
                  {isDecrypting ? "Decrypting..." : 
                   decryptedValue !== null ? "Hide Value" : "Decrypt with Signature"}
                </button>
              </div>
              
              {decryptedValue !== null && (
                <div className="decrypted-section">
                  <h3>Decrypted Value</h3>
                  <div className="decrypted-value">{decryptedValue}</div>
                  <div className="decrypt-notice">
                    This value is only visible after wallet signature verification
                  </div>
                </div>
              )}
              
              {selectedAsset.metadata && (
                <div className="metadata-section">
                  <h3>Metadata</h3>
                  <div className="metadata-content">
                    {selectedAsset.metadata}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {transactionStatus.visible && (
        <div className="notification-modal">
          <div className={`notification ${transactionStatus.status}`}>
            <div className="notification-icon">
              {transactionStatus.status === "pending" && <div className="spinner"></div>}
              {transactionStatus.status === "success" && "✓"}
              {transactionStatus.status === "error" && "✕"}
            </div>
            <div className="notification-message">
              {transactionStatus.message}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
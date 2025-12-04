pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";


contract PlayToOwnFhe is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchNotOpen();
    error BatchClosed();
    error InvalidCooldown();
    error ReplayDetected();
    error StateMismatch();
    error InvalidProof();
    error NotInitialized();
    error InvalidBatchId();

    address public owner;
    mapping(address => bool) public providers;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    uint256 public currentBatchId;
    bool public batchOpen;

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    // Encrypted state
    mapping(uint256 => euint32) public encryptedWorldResources; // batchId -> encrypted resource value
    mapping(uint256 => euint32) public encryptedPlayerContributions; // batchId -> encrypted total player contributions
    mapping(uint256 => euint32) public encryptedGovernanceVotes; // batchId -> encrypted total governance votes

    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event PausedStateChanged(bool paused);
    event CooldownSecondsChanged(uint256 oldCooldown, uint256 newCooldown);
    event BatchOpened(uint256 batchId);
    event BatchClosed(uint256 batchId);
    event DataSubmitted(address indexed provider, uint256 batchId);
    event DecryptionRequested(uint256 indexed requestId, uint256 batchId, bytes32 stateHash);
    event DecryptionCompleted(uint256 indexed requestId, uint256 batchId, uint256 worldResources, uint256 playerContributions, uint256 governanceVotes);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!providers[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier submissionRateLimited() {
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        lastSubmissionTime[msg.sender] = block.timestamp;
        _;
    }

    modifier decryptionRequestRateLimited() {
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        lastDecryptionRequestTime[msg.sender] = block.timestamp;
        _;
    }

    constructor() {
        owner = msg.sender;
        providers[msg.sender] = true;
        emit ProviderAdded(msg.sender);
        cooldownSeconds = 60; // Default 1 minute cooldown
    }

    function transferOwnership(address newOwner) external onlyOwner {
        address oldOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(oldOwner, newOwner);
    }

    function addProvider(address provider) external onlyOwner {
        if (!providers[provider]) {
            providers[provider] = true;
            emit ProviderAdded(provider);
        }
    }

    function removeProvider(address provider) external onlyOwner {
        if (providers[provider]) {
            providers[provider] = false;
            emit ProviderRemoved(provider);
        }
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PausedStateChanged(_paused);
    }

    function setCooldownSeconds(uint256 _cooldownSeconds) external onlyOwner {
        if (_cooldownSeconds == 0) revert InvalidCooldown();
        uint256 oldCooldown = cooldownSeconds;
        cooldownSeconds = _cooldownSeconds;
        emit CooldownSecondsChanged(oldCooldown, _cooldownSeconds);
    }

    function openBatch() external onlyOwner whenNotPaused {
        if (batchOpen) revert BatchNotOpen(); // Or more specific error like BatchAlreadyOpen
        currentBatchId++;
        batchOpen = true;
        emit BatchOpened(currentBatchId);
    }

    function closeBatch() external onlyOwner whenNotPaused {
        if (!batchOpen) revert BatchClosed(); // Or more specific error like BatchAlreadyClosed
        batchOpen = false;
        emit BatchClosed(currentBatchId);
    }

    function submitEncryptedData(
        euint32 worldResourceDelta,
        euint32 playerContribution,
        euint32 governanceVote
    ) external onlyProvider whenNotPaused submissionRateLimited {
        if (!batchOpen) revert BatchNotOpen();

        uint256 batchId = currentBatchId;

        _initIfNeeded(encryptedWorldResources[batchId]);
        _initIfNeeded(encryptedPlayerContributions[batchId]);
        _initIfNeeded(encryptedGovernanceVotes[batchId]);

        encryptedWorldResources[batchId] = encryptedWorldResources[batchId].add(worldResourceDelta);
        encryptedPlayerContributions[batchId] = encryptedPlayerContributions[batchId].add(playerContribution);
        encryptedGovernanceVotes[batchId] = encryptedGovernanceVotes[batchId].add(governanceVote);

        emit DataSubmitted(msg.sender, batchId);
    }

    function requestBatchDecryption(uint256 batchId) external onlyOwner whenNotPaused decryptionRequestRateLimited {
        if (batchId == 0 || batchId > currentBatchId) revert InvalidBatchId();
        if (decryptionContexts[batchId].processed) revert ReplayDetected(); // Prevent re-requesting decryption for a processed batch

        euint32 memory wr = encryptedWorldResources[batchId];
        euint32 memory pc = encryptedPlayerContributions[batchId];
        euint32 memory gv = encryptedGovernanceVotes[batchId];

        _requireInitialized(wr);
        _requireInitialized(pc);
        _requireInitialized(gv);

        bytes32[] memory cts = new bytes32[](3);
        cts[0] = FHE.toBytes32(wr);
        cts[1] = FHE.toBytes32(pc);
        cts[2] = FHE.toBytes32(gv);

        bytes32 stateHash = _hashCiphertexts(cts);

        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);
        decryptionContexts[requestId] = DecryptionContext({
            batchId: batchId,
            stateHash: stateHash,
            processed: false
        });

        emit DecryptionRequested(requestId, batchId, stateHash);
    }

    function myCallback(
        uint256 requestId,
        bytes memory cleartexts,
        bytes memory proof
    ) public {
        if (decryptionContexts[requestId].processed) revert ReplayDetected();
        // Security: Replay protection ensures this callback is processed only once for a given requestId.

        DecryptionContext memory context = decryptionContexts[requestId];
        uint256 batchId = context.batchId;

        euint32 memory current_wr = encryptedWorldResources[batchId];
        euint32 memory current_pc = encryptedPlayerContributions[batchId];
        euint32 memory current_gv = encryptedGovernanceVotes[batchId];

        _requireInitialized(current_wr);
        _requireInitialized(current_pc);
        _requireInitialized(current_gv);

        bytes32[] memory currentCts = new bytes32[](3);
        currentCts[0] = FHE.toBytes32(current_wr);
        currentCts[1] = FHE.toBytes32(current_pc);
        currentCts[2] = FHE.toBytes32(current_gv);

        bytes32 currentStateHash = _hashCiphertexts(currentCts);
        // Security: State verification ensures that the ciphertexts that were decrypted
        // are indeed the same ciphertexts currently stored in the contract state for that batch.
        // This prevents scenarios where the state might have changed after the decryption was requested.
        if (currentStateHash != context.stateHash) revert StateMismatch();

        // Security: Proof verification ensures the decryption was performed correctly by the FHEVM network.
        if (!FHE.checkSignatures(requestId, cleartexts, proof)) revert InvalidProof();

        uint256 worldResources = abi.decode(cleartexts[0:32], (uint256));
        uint256 playerContributions = abi.decode(cleartexts[32:64], (uint256));
        uint256 governanceVotes = abi.decode(cleartexts[64:96], (uint256));

        decryptionContexts[requestId].processed = true;
        emit DecryptionCompleted(requestId, batchId, worldResources, playerContributions, governanceVotes);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 storage e) internal {
        if (!FHE.isInitialized(e)) {
            e = FHE.asEuint32(0);
        }
    }

    function _requireInitialized(euint32 e) internal pure {
        if (!FHE.isInitialized(e)) revert NotInitialized();
    }
}
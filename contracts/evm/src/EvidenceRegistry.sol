// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @title EvidenceRegistry
/// @notice Optional EVM mirror of the Solana evidence registry. Anchors a
///         32-byte report/evidence digest per authority. No content is stored.
/// @dev One attestation per (authority, digest); revoke flips a flag.
contract EvidenceRegistry {
    uint8 public constant MAX_KIND = 3;

    struct Attestation {
        address authority;
        uint8 kind;
        bytes32 uriHash;
        uint64 createdAt;
        bool revoked;
    }

    mapping(address => mapping(bytes32 => Attestation)) private _attestations;

    event Attested(
        address indexed authority,
        bytes32 indexed digest,
        uint8 kind,
        bytes32 uriHash,
        uint64 createdAt
    );
    event Revoked(address indexed authority, bytes32 indexed digest);

    error AlreadyAttested(bytes32 digest);
    error InvalidKind(uint8 kind);
    error UnknownDigest(bytes32 digest);
    error AlreadyRevoked(bytes32 digest);

    function attest(bytes32 digest, uint8 kind, bytes32 uriHash) external {
        if (_attestations[msg.sender][digest].authority != address(0)) {
            revert AlreadyAttested(digest);
        }
        if (kind > MAX_KIND) revert InvalidKind(kind);

        _attestations[msg.sender][digest] = Attestation({
            authority: msg.sender,
            kind: kind,
            uriHash: uriHash,
            createdAt: uint64(block.timestamp),
            revoked: false
        });

        emit Attested(msg.sender, digest, kind, uriHash, uint64(block.timestamp));
    }

    function revoke(bytes32 digest) external {
        Attestation storage attestation = _attestations[msg.sender][digest];
        if (attestation.authority == address(0)) revert UnknownDigest(digest);
        if (attestation.revoked) revert AlreadyRevoked(digest);

        attestation.revoked = true;
        emit Revoked(msg.sender, digest);
    }

    function getAttestation(address authority, bytes32 digest)
        external
        view
        returns (Attestation memory)
    {
        return _attestations[authority][digest];
    }
}

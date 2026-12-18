//! Evidence Registry — anchors report/evidence digests on Solana.
//!
//! One PDA per `(authority, digest)`, so the same digest can be attested by
//! different organisations and an authority cannot silently overwrite its own
//! attestation. `revoke` flips a flag; history is never deleted.
//!
//! The program stores no free-form content: only a 32-byte digest, a bounded
//! kind, and a 32-byte URI hash. Content-addressed storage belongs offchain
//! (IPFS/object storage); this account is the public commitment.

use anchor_lang::prelude::*;

declare_id!("Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS");

/// Replace with the real program id from `anchor keys list` before deploying.
/// The API reads `EVIDENCE_REGISTRY_PROGRAM_ID`, not this constant.
pub const ATTESTATION_SEED: &[u8] = b"attestation";
pub const MAX_KIND: u8 = 3;

#[program]
pub mod evidence_registry {
    use super::*;

    pub fn attest(
        ctx: Context<Attest>,
        digest: [u8; 32],
        kind: u8,
        uri_hash: [u8; 32],
    ) -> Result<()> {
        validate_kind(kind)?;
        let clock = Clock::get()?;
        let attestation = &mut ctx.accounts.attestation;
        attestation.authority = ctx.accounts.authority.key();
        attestation.digest = digest;
        attestation.kind = kind;
        attestation.uri_hash = uri_hash;
        attestation.created_at = clock.unix_timestamp;
        attestation.bump = ctx.bumps.attestation;
        attestation.revoked = false;

        emit!(Attested {
            authority: attestation.authority,
            digest,
            kind,
            uri_hash,
            created_at: attestation.created_at,
        });
        Ok(())
    }

    pub fn revoke(ctx: Context<Revoke>, digest: [u8; 32]) -> Result<()> {
        let _ = digest;
        let attestation = &mut ctx.accounts.attestation;
        require!(!attestation.revoked, RegistryError::AlreadyRevoked);
        attestation.revoked = true;

        emit!(Revoked {
            authority: attestation.authority,
            digest: attestation.digest,
        });
        Ok(())
    }
}

pub fn validate_kind(kind: u8) -> Result<()> {
    require!(kind <= MAX_KIND, RegistryError::InvalidKind);
    Ok(())
}

#[derive(Accounts)]
#[instruction(digest: [u8; 32])]
pub struct Attest<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = Attestation::SPACE,
        seeds = [ATTESTATION_SEED, authority.key().as_ref(), digest.as_ref()],
        bump
    )]
    pub attestation: Account<'info, Attestation>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(digest: [u8; 32])]
pub struct Revoke<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [ATTESTATION_SEED, authority.key().as_ref(), digest.as_ref()],
        bump = attestation.bump,
        has_one = authority
    )]
    pub attestation: Account<'info, Attestation>,
}

#[account]
pub struct Attestation {
    pub authority: Pubkey,
    pub digest: [u8; 32],
    pub kind: u8,
    pub uri_hash: [u8; 32],
    pub created_at: i64,
    pub bump: u8,
    pub revoked: bool,
}

impl Attestation {
    /// 8-byte discriminator + 32 + 32 + 1 + 32 + 8 + 1 + 1.
    pub const SPACE: usize = 8 + 32 + 32 + 1 + 32 + 8 + 1 + 1;
}

#[event]
pub struct Attested {
    pub authority: Pubkey,
    pub digest: [u8; 32],
    pub kind: u8,
    pub uri_hash: [u8; 32],
    pub created_at: i64,
}

#[event]
pub struct Revoked {
    pub authority: Pubkey,
    pub digest: [u8; 32],
}

#[error_code]
pub enum RegistryError {
    #[msg("kind must be between 0 and 3")]
    InvalidKind,
    #[msg("attestation is already revoked")]
    AlreadyRevoked,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_kinds_zero_through_three() {
        for kind in 0..=MAX_KIND {
            assert!(validate_kind(kind).is_ok(), "kind {kind} should be accepted");
        }
    }

    #[test]
    fn rejects_unknown_kinds() {
        assert!(validate_kind(MAX_KIND + 1).is_err());
        assert!(validate_kind(u8::MAX).is_err());
    }

    #[test]
    fn account_space_matches_fields() {
        assert_eq!(
            Attestation::SPACE,
            8 + 32 + 32 + 1 + 32 + 8 + 1 + 1
        );
    }
}

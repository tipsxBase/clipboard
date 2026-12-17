use super::*;
use aes_gcm::{
    aead::{Aead, Payload},
    Aes256Gcm, KeyInit, Nonce,
};
use ring::{hmac, pbkdf2};
use std::num::NonZeroU32;

pub fn hex(data: &[u8]) -> String {
    data.iter().map(|v| format!("{v:02x}")).collect()
}
pub fn random_id() -> String {
    hex(&rand::random::<[u8; 16]>())
}

#[derive(Serialize, Deserialize)]
pub struct Manifest {
    version: u8,
    pub id: String,
    salt: [u8; 16],
    wrapped: Vec<u8>,
}

fn derive(password: &str, salt: &[u8]) -> Vault {
    let mut bytes = [0; 32];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        NonZeroU32::new(600_000).unwrap(),
        salt,
        password.as_bytes(),
        &mut bytes,
    );
    Vault(bytes)
}
impl Manifest {
    pub fn create(password: &str) -> Res<(Self, Vault)> {
        let salt = rand::random::<[u8; 16]>();
        let id = random_id();
        let vault = Vault(rand::random());
        let wrapped = derive(password, &salt).seal(&id, &vault.0)?;
        Ok((
            Self {
                version: 1,
                id,
                salt,
                wrapped,
            },
            vault,
        ))
    }
    pub fn unlock(&self, password: &str) -> Res<Vault> {
        if self.version != 1 || !is_id(&self.id) {
            return Err("Unsupported repository".into());
        }
        let raw = derive(password, &self.salt).open(&self.id, &self.wrapped)?;
        Ok(Vault(raw.try_into().map_err(|_| "Invalid repository key")?))
    }
}
pub struct Vault(pub [u8; 32]);
impl Drop for Vault {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.0);
    }
}
impl Vault {
    pub fn seal(&self, name: &str, data: &[u8]) -> Res<Vec<u8>> {
        let nonce = rand::random::<[u8; 12]>();
        let mut out = nonce.to_vec();
        out.extend(
            Aes256Gcm::new((&self.0).into())
                .encrypt(
                    Nonce::from_slice(&nonce),
                    Payload {
                        msg: data,
                        aad: name.as_bytes(),
                    },
                )
                .map_err(|_| "Encryption failed")?,
        );
        Ok(out)
    }
    pub fn open(&self, name: &str, data: &[u8]) -> Res<Vec<u8>> {
        if data.len() < 28 {
            return Err("Incomplete ciphertext".into());
        }
        Aes256Gcm::new((&self.0).into())
            .decrypt(
                Nonce::from_slice(&data[..12]),
                Payload {
                    msg: &data[12..],
                    aad: name.as_bytes(),
                },
            )
            .map_err(|_| "Wrong password or corrupted data".into())
    }
    pub fn object(&self, data: &[u8]) -> String {
        hex(hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &self.0), data).as_ref())
    }
}
#[test]
fn repository_authentication() {
    let (m, v) = Manifest::create("test fixture").unwrap();
    let data = v.seal("a", b"sample").unwrap();
    assert_eq!(
        m.unlock("test fixture").unwrap().open("a", &data).unwrap(),
        b"sample"
    );
    assert!(m.unlock("wrong").is_err());
    assert!(v.open("b", &data).is_err());
    assert!(Vault([0; 32]).open("a", &data).is_err());
    let mut bad = data;
    bad[15] ^= 1;
    assert!(v.open("a", &bad).is_err());
}

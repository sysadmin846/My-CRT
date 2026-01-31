use keyring::Entry;

const SERVICE_NAME: &str = "my-mobax";

pub struct KeychainStore;

impl KeychainStore {
  pub fn get_password(session_id: &str) -> Result<String, keyring::Error> {
    let entry = Entry::new(SERVICE_NAME, session_id)?;
    entry.get_password()
  }

  pub fn set_password(session_id: &str, password: &str) -> Result<(), keyring::Error> {
    let entry = Entry::new(SERVICE_NAME, session_id)?;
    entry.set_password(password)
  }

  pub fn delete_password(session_id: &str) -> Result<(), keyring::Error> {
    let entry = Entry::new(SERVICE_NAME, session_id)?;
    entry.delete_password()
  }
}


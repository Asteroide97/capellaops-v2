from pydantic import ConfigDict, SecretStr, BaseModel, EmailStr, Field, field_validator, model_validator

from app.schemas.common import EmpresaSummary, MembershipSummary, UserSummary


class RegisterStartRequest(BaseModel):
    empresa_nombre: str = Field(min_length=2, max_length=160)
    empresa_razon_social: str | None = Field(default=None, max_length=180)
    empresa_rfc: str | None = Field(default=None, max_length=32)
    empresa_giro: str | None = Field(default=None, max_length=120)
    empresa_telefono: str | None = Field(default=None, max_length=40)
    empresa_email_contacto: EmailStr | None = None
    empresa_pais: str | None = Field(default=None, max_length=80)
    empresa_estado: str | None = Field(default=None, max_length=80)
    empresa_ciudad: str | None = Field(default=None, max_length=80)
    empresa_direccion: str | None = Field(default=None, max_length=500)
    nombre_completo: str = Field(min_length=2, max_length=160)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    plan_code: str = Field(default="basico")
    recaptcha_token: str | None = Field(default=None, max_length=4096)

    @field_validator("empresa_email_contacto", mode="before")
    @classmethod
    def normalize_contact_email(cls, value):
        if isinstance(value, str) and not value.strip():
            return None
        return value


class EmployeeStartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    invitation_token: SecretStr
    nombre_completo: str = Field(min_length=2, max_length=160, pattern=r"^\S.*\S$")
    email: EmailStr
    recaptcha_token: str | None = Field(default=None, max_length=4096)


class RegisterStartResponse(BaseModel):
    ok: bool
    message: str
    pending_id: str
    company_name: str | None = None
    masked_email: str
    cooldown_seconds: int
    expires_in_seconds: int


class RegisterVerifyRequest(BaseModel):
    campaign: str | None = None
    pending_id: str = Field(min_length=1, max_length=64)
    code: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")


class EmployeeVerifyRequest(RegisterVerifyRequest):
    model_config = ConfigDict(extra="forbid")
    pending_id: str | None = Field(default=None, min_length=1, max_length=64)
    email: EmailStr | None = None
    invitation_token: SecretStr
    password: str = Field(min_length=8, max_length=128)

    @model_validator(mode="after")
    def require_one_reference(self):
        if (self.pending_id is None) == (self.email is None):
            raise ValueError("Indica una sola referencia de la solicitud.")
        return self


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    empresa_id: str | None = None


class PasswordResetStartRequest(BaseModel):
    recaptcha_token: str | None = Field(default=None, max_length=4096)
    email: EmailStr
    phone: str | None = Field(default=None, min_length=8, max_length=32)


class PasswordResetGenericResponse(BaseModel):
    ok: bool
    message: str
    cooldown_seconds: int
    expires_in_seconds: int


class PasswordResetVerifyRequest(BaseModel):
    email: EmailStr
    phone: str | None = Field(default=None, min_length=8, max_length=32)
    code: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")


class PasswordResetVerifyResponse(BaseModel):
    reset_token: str
    expires_in_minutes: int


class PasswordResetCompleteRequest(BaseModel):
    reset_token: str = Field(min_length=16, max_length=255)
    new_password: str = Field(min_length=8, max_length=128)


class PasswordResetCompleteResponse(BaseModel):
    ok: bool
    message: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str
    user: UserSummary
    empresa: EmpresaSummary
    membership: MembershipSummary

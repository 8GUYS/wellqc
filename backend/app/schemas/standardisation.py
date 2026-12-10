from pydantic import BaseModel, Field, field_validator
from typing import List, Optional
from backend.app.core.security import detect_sql_injection, validate_safe_identifier


class AliasCreateRequest(BaseModel):
    standardMnemonic: str = Field(..., max_length=40)
    # Allow up to 500 in schema so validate_alias_for_curve returns our plain 400 message for >255 chars (Item 48)
    alias: str = Field(..., max_length=500)
    addedBy: Optional[str] = Field(None, max_length=100)  # Ignored server-side (Item 46)
    scope: Optional[str] = Field("personal", max_length=20)  # "personal" | "company" (Item 41)
    suggestGlobal: Optional[bool] = False
    applyToWells: Optional[List[str]] = None

    @field_validator("standardMnemonic")
    @classmethod
    def validate_standard_mnemonic(cls, v: str) -> str:
        threat = detect_sql_injection(v, "standard_mnemonic")
        if threat:
            raise ValueError(f"Malicious input detected: {threat}")
        return validate_safe_identifier(v, "Mnemonic", max_len=40)

    @field_validator("alias")
    @classmethod
    def validate_alias_text(cls, v: str) -> str:
        # Item 48: Accept any LAS curve characters (spaces, slashes, parentheses, #, etc.); only trim ends
        return v.strip()


class AliasCheckRequest(BaseModel):
    alias: str = Field(..., max_length=500)
    scope: Optional[str] = Field("personal", max_length=20)


class AliasUpdateRequest(BaseModel):
    standardMnemonic: str = Field(..., max_length=40)
    oldAlias: str = Field(..., max_length=500)
    newAlias: str = Field(..., max_length=500)

    @field_validator("standardMnemonic")
    @classmethod
    def validate_standard_mnemonic(cls, v: str) -> str:
        threat = detect_sql_injection(v, "standard_mnemonic")
        if threat:
            raise ValueError(f"Malicious input detected: {threat}")
        return validate_safe_identifier(v, "Mnemonic", max_len=40)

    @field_validator("oldAlias", "newAlias")
    @classmethod
    def validate_alias_text(cls, v: str) -> str:
        return v.strip()


class AliasDeleteRequest(BaseModel):
    standardMnemonic: Optional[str] = Field(None, max_length=40)
    alias: Optional[str] = Field(None, max_length=500)
    applyToWells: Optional[List[str]] = None

    @field_validator("standardMnemonic")
    @classmethod
    def validate_standard_mnemonic(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        threat = detect_sql_injection(v, "standard_mnemonic")
        if threat:
            raise ValueError(f"Malicious input detected: {threat}")
        return validate_safe_identifier(v, "Mnemonic", max_len=40)

    @field_validator("alias")
    @classmethod
    def validate_alias_text(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return v.strip()

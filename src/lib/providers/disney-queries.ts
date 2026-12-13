/** Query GraphQL bamgrid yang dipakai web Disney+ (diambil dari request asli, tanpa data pengguna). */

export const PROFILE_VIEW_DATA_QUERY = `
  query profileViewData {
    me {
      account {
        id
        activeProfile {
          ...profile
        }
        profiles {
          ...profile
        }
        attributes {
          maxNumberOfProfilesAllowed
        }
      }
    }
  }
  
fragment profile on Profile {
  id
  name
  isAge21Verified
  attributes {
    avatar {
      id
      userSelected
    }
    isDefault
    isGeminiOnboarded
    kidsModeEnabled
    languagePreferences {
      appLanguage
      playbackLanguage
      preferAudioDescription
      preferSDH
      subtitleLanguage
      subtitlesEnabled
    }
    linkedProfile {
      huluProfileId
      pinProtected
      profileId
      profileLinkType
    }
    parentalControls {
      experienceCohort {
        cohortId
        cohortValue
        contentRatingSelected
      }
      kidProofExitEnabled
      isPinProtected
      liveAndUnratedContent {
        enabled
        available
      }
      showPersonalizationToggle
      verts {
        toggleState
      }
    }
    playbackSettings {
      autoplay
      backgroundVideo
      prefer133
      preferImaxEnhancedVersion
      previewAudioOnHome
      previewVideoOnHome
    }
    privacySettings {
      consents {
        consentType
        value
      }
    }
    profileLinked
  }
  avatar {
    id
    type
    images {
      masterId
      url
    }
    texts {
      content
    }
  }
  personalInfo {
    dateOfBirth
    gender
    age
  }
  maturityRating {
    ...maturityRating
  }
  metadata {
    globalTimeOverride
  }
  flows {
    personalInfo {
      eligibleForCollection
      requiresCollection
    }
    star {
      eligibleForOnboarding
      isOnboarded
    }
  }
}

fragment maturityRating on MaturityRating {
  ratingSystem
  ratingSystemValues
  contentMaturityRating
  maxRatingSystemValue
  isMaxContentMaturityRating
  suggestedMaturityRatings {
    minimumAge
    maximumAge
    ratingSystemValue
  }
}
`;

export const LIST_ACCOUNT_DEVICES_QUERY = `
query listAccountDevices {
  listAccountDevices{
    devices {
      accountDevice {
          deviceId
          deviceFamily
          applicationRuntime
          deviceProfile
          friendlyDeviceName,
          formFactor
      }
      locationV2 {
          physical {
            timeZone {
                utcOffset
                utcOffsetWithDst
                inDst
            }
            countryCode
            cityName
            stateName
          }
      }
      sessionDetails {
        profileId
        profileInfo {
          profileName
          profileAvatar {
            id
            url
            text {
              content
            }
          }
        }
        generatedOn
        expiresOn
      }
    }
  }
}
`;

export const IDENTITY_INFO_QUERY = `query identityInfoQuery {
  me {
    identity {
      id
      email
    }
  }
}`;

export const REQUEST_OTP_MUTATION = `mutation requestOtp($input: RequestOtpInput!) {
  requestOtp(requestOtp: $input) {
    accepted
  }
}`;

export const AUTHENTICATE_WITH_OTP_MUTATION = `mutation authenticateWithOtp($input: AuthenticateWithOtpInput!) {
  authenticateWithOtp(authenticateWithOtp: $input) {
    actionGrant
  }
}`;

export const LOGOUT_ACCOUNT_DEVICE_MUTATION = `mutation logoutAccountDeviceWithActionGrant($input: LogoutAccountDeviceWithActionGrantInput!) {
  logoutAccountDeviceWithActionGrant(logoutAccountDevice: $input) {
    accepted
  }
}`;

export const UPDATE_PROFILE_NAME_MUTATION = `mutation updateProfileName($input: UpdateProfileNameInput!) {
  updateProfileName(updateProfileName: $input) {
    accepted
  }
}`;

export const UPDATE_PROFILE_AVATAR_MUTATION = `mutation updateProfileAvatar($input: UpdateProfileAvatarInput!) {
  updateProfileAvatar(updateProfileAvatar: $input) {
    accepted
  }
}`;

export const EXCHANGE_ACCESS_TOKEN_FOR_ACTION_GRANT_MUTATION = `mutation exchangeAccessTokenForActionGrant($input: ExchangeAccessTokenForActionGrantInput!) {
  exchangeAccessTokenForActionGrant(input: $input) {
    actionGrant
  }
}`;

export const UPDATE_PROFILE_PIN_MUTATION = `mutation updateProfilePinWithActionGrant($input: UpdateProfilePinWithActionGrantInput!) {
  updateProfilePinWithActionGrant(updateProfilePinWithActionGrant: $input) {
    accepted
  }
}`;

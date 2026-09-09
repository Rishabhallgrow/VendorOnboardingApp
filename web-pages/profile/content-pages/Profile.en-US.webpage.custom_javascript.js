// AGTRP110826++ Presentation-only hooks for the native Power Pages profile page v9.
(function () {
  "use strict";

  function initializeVendorProfilePresentation() {
    document.body.classList.add("vendor-profile-page");

    var profileForm = document.querySelector('form[action*="/Profile"], form[action*="/profile"], .profile-page');
    if (profileForm) {
      profileForm.classList.add("vendor-profile-native");
    }

    var profileImage = document.querySelector('.profile-page img, form[action*="/Profile"] img, form[action*="/profile"] img');
    if (profileImage && !profileImage.getAttribute("alt")) {
      profileImage.setAttribute("alt", "Vendor account profile");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeVendorProfilePresentation, { once: true });
  } else {
    initializeVendorProfilePresentation();
  }
})();
// AGTRP110826--

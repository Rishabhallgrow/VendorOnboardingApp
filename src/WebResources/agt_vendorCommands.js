var VendorCommands = (function () {

    function approveVendor() {
        try {

            var recordId = Xrm.Page.data.entity.getId();

            if (!recordId) {
                throw new Error("Please save the record first.");
            }

            recordId = recordId.replace("{", "").replace("}", "");

            var data = {
                "agt_vendorstatus": 747500001
            };

            Xrm.WebApi.updateRecord("agt_vendor", recordId, data).then(
                function success() {
                    Xrm.Navigation.openAlertDialog({ text: "Vendor Approved successfully." });
                    Xrm.Page.data.refresh();
                },
                function (error) {
                    throw new Error(error.message);
                }
            );

        } catch (e) {
            console.error(e);
            Xrm.Navigation.openAlertDialog({ text: e.message });
        }
    }

    function rejectVendor() {
        try {

            var recordId = Xrm.Page.data.entity.getId();

            if (!recordId) {
                throw new Error("Please save the record first.");
            }

            recordId = recordId.replace("{", "").replace("}", "");

            var data = {
                "agt_vendorstatus": 747500002
            };

            Xrm.WebApi.updateRecord("agt_vendor", recordId, data).then(
                function success() {
                    Xrm.Navigation.openAlertDialog({ text: "Vendor Rejected successfully." });
                    Xrm.Page.data.refresh();
                },
                function (error) {
                    throw new Error(error.message);
                }
            );

        } catch (e) {
            console.error(e);
            Xrm.Navigation.openAlertDialog({ text: e.message });
        }
    }

    return {
        approveVendor: approveVendor,
        rejectVendor: rejectVendor
    };

})();
/**
 * Making a new blank ("origbf") record from a profile: an Original Bibframe record that starts
 * empty in Marva and is later sent to Folio.
 *
 * Used by the load screen ("Original Bibframe (origbf) Record") and by Workflows (the sheet's
 * Actions menu), so the two make the same record. The whole recipe, in order:
 *
 *   1. ask the backend for the record's id, its 001 (utilsNetwork.getMarva001)
 *   2. a copy of the profile, with the record keeping fields set on it: log, procInfo, eId,
 *      marvaLocalId (the 001), user, status
 *   3. the Work and the Instance are given their URIs and pointed at each other (utilsParse.linkInstancesWorks)
 *   4. newResource is set, the export then leaves out the small "changed" admin metadata
 *   5. the primary Admin Metadata is added to the Instance (or Hub): the 001 as its local
 *      identifier, status new, encoding level preliminary, the cataloger id, today's date...
 *   6. IBC and Monograph Instances get two more empty identifier fields (LCCN / ISBN)
 *   7. the profile's default values are filled in (profileStore.addAllDefaults), which needs the
 *      record to be the profile store's activeProfile
 *   8. the events are logged (001_REQUESTED, CREATED_RECORD) and the record is saved to the
 *      Marva backend first thing, so it is on record
 *
 * This file does 2 to 6. The steps that need the network or the activeProfile (1, 7, 8) are the
 * caller's: Load.vue loadUrl, workflowStore.loadRow / addNewRecords.
 */

import short from 'short-uuid'

import utilsParse from './utils_parse'

import { useProfileStore } from '@/stores/profile'
import { usePreferenceStore } from '@/stores/preference'

// the eIds given out by build(), they are made from the time and two records made in the same
// millisecond must not get the same one
let lastEIdTime = 0

const utilsBlankRecord = {

  /**
  * A new eId, the same shape the load screen makes ('e' + the time in milliseconds), never the same twice
  * @return {string}
  */
  newEId: function(){
    lastEIdTime = Math.max(Date.now(), lastEIdTime + 1)
    return 'e' + lastEIdTime.toString()
  },

  /**
  * Is this what the backend gave as a record id (getMarva001 answers 0000000000 when it could
  * not be reached, the load screen falls back to !!testValue!!)
  * @param {string} marva001
  * @return {boolean}
  */
  isRealId: function(marva001){
    return typeof marva001 === 'string' && marva001.trim() !== '' && !/^0+$/.test(marva001.trim()) && marva001 !== '!!testValue!!'
  },

  /**
  * Build a whole new blank record from a profile, steps 2 to 6 of the recipe at the top of this
  * file. It still needs its default values (profileStore.addAllDefaults, with the record as the
  * activeProfile).
  *
  * @param {string} instanceProfileId - the instance rt of the profile to use, lc:RT:bf2:Monograph:Instance
  * @param {string} marva001 - the id the backend gave for the record
  * @param {object} options - { eId: reuse this eId instead of making a new one,
  *   uniqueGuids: give every component and value of the record a @guid of its own (see giveUniqueGuids) }
  * @return {object|null} - the record, null when no profile has that instance rt
  */
  build: function(instanceProfileId, marva001, options = {}){
    let profiles = useProfileStore().profiles
    let useProfile = null
    for (let key in profiles){
      if (profiles[key].rtOrder && profiles[key].rtOrder.indexOf(instanceProfileId) > -1){
        useProfile = JSON.parse(JSON.stringify(profiles[key]))
      }
    }
    if (useProfile === null){ return null }

    if (!useProfile.log){ useProfile.log = [] }
    // setup the log and set the procinfo so the post process knows what to do with this record
    useProfile.log.push({ action: 'loadInstance', from: '' })
    useProfile.procInfo = "update instance"
    // also give it an ID for storage
    useProfile.eId = (options.eId) ? options.eId : this.newEId()
    useProfile.neweId = true
    // LOCAL Marva ID
    useProfile.marvaLocalId = marva001
    useProfile.user = usePreferenceStore().returnUserNameForSaving
    useProfile.status = 'unposted'

    // made from scratch, so we need to link the instances and work together
    useProfile = utilsParse.linkInstancesWorks(useProfile)
    useProfile.newResource = true

    this.addAdminMetadata(useProfile, marva001)

    if (options.uniqueGuids){ this.giveUniqueGuids(useProfile) }

    return useProfile
  },

  /**
  * Give every component of a record, and every value in it, a new @guid.
  *
  * A blank record is a copy of the profile, so its components carry the profile's own @guids
  * (and the fields addAdminMetadata adds have fixed ones). That is fine in the editor, which has
  * one record open. Where several records are open at once (Workflows) two blank records would
  * share every @guid, and the profile store looks components and values up by @guid.
  *
  * @param {object} profile - the record, changed in place
  * @return {object} - the record
  */
  giveUniqueGuids: function(profile){
    let walk = (node) => {
      if (Array.isArray(node)){
        for (let n of node){ walk(n) }
      } else if (node && typeof node === 'object'){
        if (node['@guid']){ node['@guid'] = short.generate() }
        for (let key in node){
          if (node[key] && typeof node[key] === 'object'){ walk(node[key]) }
        }
      }
    }
    for (let rt in profile.rt){
      for (let ptId in profile.rt[rt].pt){
        let pt = profile.rt[rt].pt[ptId]
        pt['@guid'] = short.generate()
        walk(pt.userValue)
      }
    }
    return profile
  },

  /**
  * For a blank record: add the Admin Metadata, which carries the record's id, to each Instance
  * or Hub of it, and the extra empty identifier fields IBC and Monograph Instances start with
  * (steps 5 and 6).
  *
  * @param {object} profile - the record, changed in place
  * @param {string} marva001 - the id the backend gave for the record
  * @return {void}
  */
  addAdminMetadata: function(profile, marva001){
    let profileStore = useProfileStore()

    //For empty profiles add the admin metadata
    for (let rt in profile.rt) {
      if (rt.includes(":Instance") || rt.includes(":Hub")) {  // :Ibc:Instance
        let pt = profile.rt[rt].pt
        let parent
        let parentId
        for (let k of Object.keys(pt)) {
          if (pt[k].parent) {
            parent = pt[k].parent
            parentId = pt[k].parentId
            break
          }
        }

        // the loaded profiles may name their templates without the bf2 segment, use whichever exists
        let targetTemplate = profileStore.resolveTemplateId("lc:RT:bf2:AdminMetadata")

        // Add the Admin Metadata with the eNumber
        pt['id_loc_gov_ontologies_bibframe_adminmetadata'] = {
          "mandatory": false,
          "parent": parent,
          "parentId": parentId,
          "id": 'id_loc_gov_ontologies_bibframe_adminmetadata',
          "propertyLabel": "Admin Metadata",
          "propertyURI": "http://id.loc.gov/ontologies/bibframe/adminMetadata",
          "repeatable": true,
          "resourceTemplates": [],
          '@guid': short.generate(),
          "type": "resource",
          "adminMetadataType": "primary",
          "userValue": {
            "@root": "http://id.loc.gov/ontologies/bibframe/adminMetadata",
            "http://id.loc.gov/ontologies/bibframe/adminMetadata": [
              {
                "@guid": short.generate(),
                "@type": "http://id.loc.gov/ontologies/bibframe/AdminMetadata",
                "http://id.loc.gov/ontologies/bibframe/identifiedBy": [
                  {
                    "@guid": short.generate(),
                    "@type": "http://id.loc.gov/ontologies/bibframe/Local",
                    "http://www.w3.org/1999/02/22-rdf-syntax-ns#value": [
                      {
                        "@guid": "8wJoYGrC8ut67SxhnXMEQp",
                        "http://www.w3.org/1999/02/22-rdf-syntax-ns#value": marva001
                      }
                    ],
                    }
                  ],
                  "http://id.loc.gov/ontologies/bibframe/status": [
                    {
                      "@guid": short.generate(),
                      "@id": "http://id.loc.gov/vocabulary/mstatus/n",
                      "http://www.w3.org/2000/01/rdf-schema#label": [
                        {
                          "@guid": short.generate(),
                          "http://www.w3.org/2000/01/rdf-schema#label": "new "
                        }
                      ],
                      "@type": "http://id.loc.gov/ontologies/bibframe/Status"
                    }
                  ],
                "http://id.loc.gov/ontologies/bibframe/agent": [
                  {
                    "@guid": short.generate(),
                    "@type": "http://id.loc.gov/ontologies/bibframe/Agent",
                    "@id": "http://id.loc.gov/vocabulary/organizations/dlcmrc",
                    "http://id.loc.gov/ontologies/bibframe/code": [
                      {
                        "@guid": short.generate(),
                        "http://id.loc.gov/ontologies/bibframe/code": "DLC-MRC",
                        "@datatype": "http://id.loc.gov/datatypes/orgs/code"
                      }
                    ]
                  }
                ],
                "http://id.loc.gov/ontologies/bibframe/assigner": [
                  {
                    "@guid": short.generate(),
                    "@type": "http://id.loc.gov/ontologies/bibframe/Organization",
                    "@id": "http://id.loc.gov/vocabulary/organizations/dlc",
                    "http://www.w3.org/2000/01/rdf-schema#label": [
                      {
                        "@guid": short.generate(),
                        "http://www.w3.org/2000/01/rdf-schema#label": "United States, Library of Congresss"
                      }
                    ],
                    "http://id.loc.gov/ontologies/bibframe/code": [
                      {
                        "@guid": short.generate(),
                        "http://id.loc.gov/ontologies/bibframe/code": "DLC",
                        "@datatype": "http://id.loc.gov/datatypes/orgs/code"
                      },
                      {
                        "@guid": short.generate(),
                        "http://id.loc.gov/ontologies/bibframe/code": "dlc",
                        "@datatype": "http://id.loc.gov/datatypes/orgs/normalized"
                      },
                      {
                        "@guid": short.generate(),
                        "http://id.loc.gov/ontologies/bibframe/code": "US-dlc",
                        "@datatype": "http://id.loc.gov/datatypes/codes/iso15511"
                      }
                    ]
                  }
                ],
                "http://id.loc.gov/ontologies/bibframe/date": [
                  {
                    "@guid": short.generate(),
                    "http://id.loc.gov/ontologies/bibframe/date": new Date().toISOString().split('T')[0]
                  }
                ],
                "http://id.loc.gov/ontologies/bibframe/descriptionAuthentication": [
                  {
                    "@guid": short.generate(),
                    "http://www.w3.org/2000/01/rdf-schema#label": [
                      {
                        "@guid": short.generate(),
                        "http://www.w3.org/2000/01/rdf-schema#label": "pcc"
                      }
                    ],
                    "@id": "http://id.loc.gov/vocabulary/marcauthen/pcc",
                    "@type": "http://id.loc.gov/ontologies/bibframe/DescriptionAuthentication"
                  }
                ],
                "http://id.loc.gov/ontologies/bibframe/descriptionConventions": [
                  {
                    "@guid": short.generate(),
                    "http://www.w3.org/2000/01/rdf-schema#label": [
                      {
                        "@guid": short.generate(),
                        "http://www.w3.org/2000/01/rdf-schema#label": "rda"
                      }
                    ],
                    "@id": "http://id.loc.gov/vocabulary/descriptionConventions/rda",
                    "@type": "http://id.loc.gov/ontologies/bibframe/DescriptionConventions"
                  },
                  {
                    "@guid": short.generate(),
                    "http://www.w3.org/2000/01/rdf-schema#label": [
                      {
                        "@guid": short.generate(),
                        "http://www.w3.org/2000/01/rdf-schema#label": "pccrda"
                      }
                    ],
                    "http://id.loc.gov/ontologies/bibframe/code": [
                      {
                        "@guid": short.generate(),
                        "http://id.loc.gov/ontologies/bibframe/code": "pccrda"
                      }
                    ],
                    "@id": "http://id.loc.gov/vocabulary/descriptionConventions/pccrda",
                    "@type": "http://id.loc.gov/ontologies/bibframe/DescriptionConventions"
                  }
                ],
                "http://id.loc.gov/ontologies/bibframe/descriptionLanguage": [
                  {
                    "@guid": short.generate(),
                    "http://www.w3.org/2000/01/rdf-schema#label": [
                      {
                        "@guid": short.generate(),
                        "http://www.w3.org/2000/01/rdf-schema#label": "English"
                      }
                    ],
                    "@id": "http://id.loc.gov/vocabulary/languages/eng",
                    "@type": "http://id.loc.gov/ontologies/bibframe/Language"
                  }
                ],
                "http://id.loc.gov/ontologies/bflc/catalogerId": [
                  {
                    "@guid": short.generate(),
                    "http://id.loc.gov/ontologies/bflc/catalogerId": usePreferenceStore().catCode
                  }
                ],
                "http://id.loc.gov/ontologies/bflc/encodingLevel": [
                  {
                    "@guid": short.generate(),
                    "@id": "http://id.loc.gov/vocabulary/menclvl/5",
                    "http://www.w3.org/2000/01/rdf-schema#label": [
                      {
                        "@guid": short.generate(),
                        "http://www.w3.org/2000/01/rdf-schema#label": "preliminary "
                      }
                    ],
                    "@type": "http://id.loc.gov/ontologies/bflc/EncodingLevel"
                  }
                ]
              }
            ]
          },
          "valueConstraint": {
            "defaults": [],
            "useValuesFrom": [],
            "valueDataType": {},
            "valueTemplateRefs": [targetTemplate]
          }
        }

        profile.rt[rt].ptOrder.push('id_loc_gov_ontologies_bibframe_adminmetadata')

        // IBC and Monograph add additional empty fields for LCCN and ISBN
        if (rt.includes("Ibc") || rt.includes("Monograph")) {

          // depending on the profile set loaded these templates are named either
          // lc:RT:bf2:Identifiers:X or lc:RT:Identifiers:X, resolve each one against
          // what is actually loaded and drop any that don't exist in either naming
          let identifierRefs = [
            "lc:RT:bf2:Identifiers:LCCN",
            "lc:RT:bf2:Identifiers:ISBN",
            "lc:RT:bf2:Identifiers:Oclc",
            "lc:RT:bf2:Identifiers:Other",
            "lc:RT:bf2:Identifiers:Local",
            "lc:RT:bf2:Identifiers:EAN",
            "lc:RT:bf2:Identifiers:Nbn",
            "lc:RT:bf2:Identifiers:LCOverseas"
          ].map((id) => profileStore.resolveTemplateId(id))
          .filter((id) => {
              if (!profileStore.rtLookup[id]){
                console.warn(`Skipping the identifier template "${id}", it is not defined in the loaded profiles`)
                return false
              }
              return true
          })
          let lccnRef = profileStore.resolveTemplateId("lc:RT:bf2:Identifiers:LCCN")

          pt['id_loc_gov_ontologies_bibframe_identifiedBy__identifiers_1'] = {
            "propertyLabel": "Identifiers",
            "propertyURI": "http://id.loc.gov/ontologies/bibframe/identifiedBy",
            "resourceTemplates": [],
            "type": "resource",
            "valueConstraint": {
              "valueTemplateRefs": identifierRefs.slice(),
              "useValuesFrom": [],
              "valueDataType": {},
              "defaults": []
            },
            "mandatory": "false",
            "repeatable": "true",
            "remark": "",
            "parent": "lc:profile:bf2:Monographlc:RT:bf2:Monograph:Instancedaaecaf9-6802-4881-9fd3-f8cb900ed605",
            "parentId": rt,
            "userValue": {
              "@guid": short.generate(),
              "@root": "http://id.loc.gov/ontologies/bibframe/identifiedBy",
              "http://id.loc.gov/ontologies/bibframe/identifiedBy": [
                {
                  "@guid": short.generate(),
                  "@type": "http://id.loc.gov/ontologies/bibframe/Isbn"
                }
              ]
            },
            "@guid": short.generate(),
            "canBeHidden": true,
            "preferenceId": "http://id.loc.gov/ontologies/bibframe/identifiedBy|" + lccnRef,
            "id": "id_loc_gov_ontologies_bibframe_identifiedBy__identifiers_1",
            "hashCode": -1526631250,
            "hashCodeId": rt + "|http://id.loc.gov/ontologies/bibframe/identifiedBy",
            "deepHierarchy": false,
            "hasData": true,
            "userModified": true,
            "dataLoaded": false
          }

          pt['id_loc_gov_ontologies_bibframe_identifiedBy__identifiers_2'] = {
            "propertyLabel": "Identifiers",
            "propertyURI": "http://id.loc.gov/ontologies/bibframe/identifiedBy",
            "resourceTemplates": [],
            "type": "resource",
            "valueConstraint": {
              "valueTemplateRefs": identifierRefs.slice(),
              "useValuesFrom": [],
              "valueDataType": {},
              "defaults": []
            },
            "mandatory": "false",
            "repeatable": "true",
            "remark": "",
            "parent": "lc:profile:bf2:Monographlc:RT:bf2:Monograph:Instancedaaecaf9-6802-4881-9fd3-f8cb900ed605",
            "parentId": rt,
            "userValue": {
              "@guid": "iR8GAKNdTi8QRq85nZtDPz",
              "@root": "http://id.loc.gov/ontologies/bibframe/identifiedBy",
              "http://id.loc.gov/ontologies/bibframe/identifiedBy": [
                {
                  "@type": "http://id.loc.gov/ontologies/bibframe/Isbn"
                }
              ]
            },
            "@guid": "1N17voF8DTBkpowpALhmtp",
            "canBeHidden": true,
            "preferenceId": "http://id.loc.gov/ontologies/bibframe/identifiedBy|" + lccnRef,
            "id": "id_loc_gov_ontologies_bibframe_identifiedBy__identifiers_2",
            "hashCode": -1526631250,
            "hashCodeId": rt + "|http://id.loc.gov/ontologies/bibframe/identifiedBy",
            "deepHierarchy": false,
            "hasData": true,
            "userModified": true,
            "dataLoaded": false,
            "activeType": "http://id.loc.gov/ontologies/bibframe/Isbn",
            "refTemplateUserValueKeys": {
              [lccnRef]: [
                "http://id.loc.gov/ontologies/bibframe/identifiedBy"
              ]
            },
            "refTemplateUserValue": {}
          }

          let startPos = profile.rt[rt].ptOrder.indexOf('id_loc_gov_ontologies_bibframe_identifiedBy__identifiers')
          profile.rt[rt].ptOrder.splice(startPos+1, 0, 'id_loc_gov_ontologies_bibframe_identifiedBy__identifiers_1')
          profile.rt[rt].ptOrder.splice(startPos+2, 0, 'id_loc_gov_ontologies_bibframe_identifiedBy__identifiers_2')
        }
      }
    }
  },

}

export default utilsBlankRecord

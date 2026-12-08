<script>
  import { usePreferenceStore } from '@/stores/preference'
  import { useConfigStore } from '@/stores/config'
  import { useProfileStore } from '@/stores/profile'


  import { mapStores, mapState, mapWritableState } from 'pinia'
  import { VueFinalModal } from 'vue-final-modal'
  import VueDragResize from 'vue3-drag-resize'


  import utilsNetwork from '@/lib/utils_network';

  // When a MARC field is parsed into a {subfieldCode: value} object, repeated subfields
  // (e.g. two $c) are stored as one string joined with this delimiter. It must never
  // reach the UI, a search, a label, or any MARC output as literal text.
  const REPEATED_VALUE_DELIMITER = '<REPEATED_MARVA_VALUE>'
  const splitRepeatedValue = (value) => {
    if (value === null || value === undefined) { return [] }
    return String(value).split(REPEATED_VALUE_DELIMITER)
  }


  export default {
    components: {
      VueFinalModal,
      VueDragResize,

    },

    data() {
      return {
        width: 0,
        height: 0,
        top: 200,
        left: 0,

        initalHeight: 800,
        initalLeft: 400,



        searching: false,

        postStatus: 'unposted',

        newNarUri: null,

        nextInputIsVoyagerModeDiacritics: false,




        oneXX: '',
        oneXXParts: {},
        oneXXErrors: [],
        oneXXResults: [],
        oneXXExactMatches: [],
        oneXXResultsTimeout: null,


        // scriptshifterLanguages: {},



        fourXX: '',
        fourXXParts: {},
        fourXXErrors: [],
        fourXXResults: [],
        fiveXXParts: {},
        fiveXXErrors: [],
        fiveXXResults: [],
        fourXXResultsTimeout: null,


        mainTitle: null,
        mainTitleLccn: null,
        mainTitleDate: null,
        mainTitleNote: '',
        instanceURI: false,
        statementOfResponsibility: null,
        statementOfResponsibilityOptions: [],

        buildHyphenated4xx: false,
        hyphenated4xx: null,

        zero46: null,

        tmpXML:false,

        MARCXml:false,
        MARCText:false,
        MARClccn:false,

        populatedValue: null,

        showPreview: false,

        showAdvanced: false,

        extraMarcStatements: [],

        add667: false,


        scriptShifterOptions: {},

        tmpErrorMessage:false,

        validating: false,
        validationResult: null,

        tagMap: { // Map between tag and expected indicators
          '053': '#0',
        },

        langs: {},
        bcp: null,
        selectedBcp: null,
        newLccn: null,
      }
    },
    computed: {
      // other computed properties
      // ...
      // gives access to this.counterStore and this.userStore
      ...mapStores(usePreferenceStore),
      ...mapStores(useConfigStore),
      ...mapStores(useProfileStore),

      ...mapWritableState(useProfileStore, ['activeProfile','showNacoStubCreateModal','activeNARStubComponent','lastComplexLookupString','savedNARModalData']),

      ...mapState(usePreferenceStore, ['diacriticUseValues', 'diacriticUse','diacriticPacks', 'styleDefault']),


      disableAddButton() {
        if (this.oneXXErrors.length > 0 || this.fourXXErrors.length > 0){
          return true
        }

        if (this.oneXX.trim() == ''){
          return true
        }

        // missing 670 info
        if (!this.mainTitle){
          return true
        }

        if (!this.goodIndicators()){
          return true
        }

        if (!this.goodTags()){
          return true
        }

        if (this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode') && !this.good670()){
          return true
        }

        if (this.checkBcp()){
          return true
        }

        if (this.validationResult && this.validationResult.validation && ['Empty subfields.', 'Empty datafields.'].includes(this.validationResult.validation[0].message)){
          return true
        }

        // TODO: add check for uniqueness in 4XXs

        return false
      }


    },

    watch: {
      // showDebugModal(newVal, oldVal) {
      //   console.log(newVal,oldVal)
      //   // if (newVal === true){
      //   //   this.loadPrefGroup()
      //   // }
      // }
    },

    methods: {
      getOneXXtag(){
        if (!this.oneXX){ return false }
        let tag = this.oneXX.substring(0,3)
        if (tag == '1XX') { return false}
        return tag
      },
      // Find exact match for authLabel in API response
      findAuthExactMatch(response, searchValue) {
        if (!response || !response.metadata || !response.metadata.values || !searchValue) {
          return []
        }

        // Normalize string for comparison (remove diacritics and lowercase)
        const normalize = (str) => {
          return str
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim()
        }

        const normalizedSearch = normalize(searchValue)
        const matches = []

        for (const uri in response.metadata.values) {
          const entry = response.metadata.values[uri]
          if (entry && entry.authLabel) {
            const normalizedAuthLabel = normalize(entry.authLabel)
            if (normalizedAuthLabel === normalizedSearch) {
              matches.push(entry)
            }
          }
        }

        return matches
      },

      // Find left-anchored matches from array of strings
      matchVariant(strings, searchValue) {
        if (!strings || !Array.isArray(strings) || !searchValue) {
          return []
        }

        // Normalize string for comparison (remove diacritics and lowercase)
        const normalize = (str) => {
          return str
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim()
        }

        const normalizedSearch = normalize(searchValue)

        return strings.filter(str => {
          const normalizedStr = normalize(str)
          return normalizedStr.startsWith(normalizedSearch)
        })
      },

      // Check that advanced mode doesn't have 670 $b ()
      good670: function(){
        let good = this.extraMarcStatements.some((row) => !row.value.includes('$b ()') && row.fieldTag == '670')
        return good
      },

      // Check that the advanced marc entry have indicators and they are valid
      goodIndicators: function(){
        let good = this.extraMarcStatements.every((row) => row.indicators.length == 2 && /[0-9# ]{2}/.test(row.indicators))
        return good
      },

      // Check that tag fields aren't empty
      goodTags: function(){
        let good = this.extraMarcStatements.every((row) => row.fieldTag.length == 3)
        return good
      },

        dragResize: function(newRect){

          this.width = newRect.width
          this.height = newRect.height
          this.top = newRect.top
          this.left = newRect.left

          this.$refs.narFieldsContent.style.height = newRect.height + 'px'

        },




        onSelectElement (event) {
          const tagName = event.target.tagName

          if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT' || tagName === 'SPAN'|| tagName === 'TD') {
            event.stopPropagation()
          }
          if (event.target.classList.contains('selectable')) {
            event.stopPropagation()
          }

        },

        async buildNacoStub(){
          if (this.instanceURI.indexOf('id.loc.gov') > -1){
            // lc thing, if we have preprod-XXXX server prfix in staging env.
            this.instanceURI = 'http://id.loc.gov' + this.instanceURI.split('id.loc.gov')[1]
          }

          let note = null
          if (this.mainTitleNote.trim().length > 0){
            note = this.mainTitleNote
          }
          let additonalFields = []
          if (this.hyphenated4xx && this.buildHyphenated4xx){

            let newField = {
              fieldTag: this.hyphenated4xx.fieldTag,
              indicators: this.hyphenated4xx.indicators
            }
            let counter = 0

            for (let subfield of Object.keys(this.hyphenated4xx)){
              if (subfield.length==1){
                // repeated subfields are joined with the delimiter, emit each as its own subfield
                for (let v of splitRepeatedValue(this.hyphenated4xx[subfield])){
                  newField[counter++] = [subfield, v.trim()]
                }
              }
            }

            additonalFields.push(newField)

          }

          // if we are in advanced mode buld the statmenents
          if (this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')){
            additonalFields=[]

            for (let field of this.extraMarcStatements){
              // console.log(field)
              let fieldTag = field.fieldTag
              let indicators = field.indicators.replace(/[#]/g,' ')

              // if they are adding a 046 dont add it automatically
              if (fieldTag == '046'){
                this.zero46 = {}
              }

              let newField = {
                fieldTag: fieldTag,
                indicators: indicators
              }
              let subfields = field.value.split(/[$‡ǂ|]/)

              for (let [idx, subfield] of subfields.entries()){
                let subfieldKey = subfield.slice(0,1)
                let value = subfield.slice(1)
                if (value && value.trim().length > 0){
                  if (/4\d\d/.test(fieldTag) && value.includes("(bcp47)")){ // check if we should add the testing note
                    this.add667 = true
                  }
                  // newField[subfieldKey] = value.trim()
                  newField[idx] = [subfieldKey, value.trim()] // use the index to maintain subfield order
                }
              }

              additonalFields.push(newField)
            }
          }

          // Non-Latin script variants with (bcp47) in subfield 7 are for PCC testing. Please do not remove or edit 4XX fields that contain subfield 7.
          if (this.fourXXParts && Object.keys(this.fourXXParts).includes('7') && this.fourXXParts['7'].includes('(bcp47)')){
            this.add667 = true
          }


          let advMode = this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')
          // console.log("additonalFields",additonalFields)
          let results = await this.profileStore.buildNacoStub(this.oneXXParts,this.fourXXParts, this.mainTitle, this.instanceURI, this.mainTitleDate, this.mainTitleLccn, note, this.zero46,this.add667, additonalFields, advMode, this.newLccn)

          this.MARCXml = results.xml
          this.MARCText = results.text
          this.MARClccn = results.lccn

          // kick off the validation process
          this.validate()

          this.showPreview = true



        },

        async validate(){
          this.validationResult = null
          this.validating = true
          // wrap in try catch
          try {
            this.validationResult = await utilsNetwork.validateNar(this.MARCXml)
            console.info("xml: ", this.MARCXml)
            console.info("validationResult: ", this.validationResult)
            // expand the message if it starts "Invalid field in record"
            if (this.validationResult.validation){
              for (let message of this.validationResult.validation){
                console.info("message: ", message)
                if (message.message.startsWith('Invalid field in record')){
                  let badTags = this.MARCXml.match(/^150|155|180|181|182|185|260|360|375|455|480|482|485|550|555|580|581|582|585|681|682|688|906|969|979$/g)
                  console.info("badTags: ", badTags)
                  if (badTags.length > 0){
                    message.message = message.message + badTags.join(" ")
                  }
                }
              }
            }
            if (this.validationResult.validated && this.validationResult.validated.status == 'error'){
              this.validationResult.validation = [{
                level: "ERROR",
                message: "Error performing validation."
              }]
            }
          } catch (error) {
            console.error("Validation error:", error)
            this.validationResult = "ERROR VALIDATING NAR"
          } finally {
            this.validating = false
          }


        },

        toggleAdvancedNARMode(){
          if (this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')){
            this.preferenceStore.setValue('--b-edit-complex-nar-advanced-mode',false)
            this.extraMarcStatements = []
          }else{
            this.preferenceStore.setValue('--b-edit-complex-nar-advanced-mode',true)
            if (this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')){
              // we are going to add the 670 as an extrMarcStatements
              let f670 = {
                fieldTag: '670',
                indicators: '##',
                value: `$a ${this.mainTitle}, ${this.mainTitleDate}:`
              }
              if (this.mainTitleNote!=''){
                f670.value = f670.value + ` $b ${this.mainTitleNote}`
              } else {
                f670.value = f670.value + ' $b ()'
              }
              if (this.instanceURI){
                f670.u = this.instanceURI
                f670.value = f670.value + ` $u ${this.instanceURI}`
              }
              // if (this.mainTitleLccn){
              //   f670.w = this.mainTitleLccn
              //   f670.value = f670.value + ` $w (DLC)${this.mainTitleLccn}`
              // }

              this.extraMarcStatements.push(f670)
            }

            // if (this.add667){
            //   let f667 = {
            //     fieldTag: '667',
            //     indicators: '##',
            //     value: `$a Non-Latin script references not evaluated.`
            //   }
            //   this.extraMarcStatements.push(f667)
            // }

            // console.log("extraMarcStatements",this.extraMarcStatements)
            // is there a 046 field already?
            let has046 = this.extraMarcStatements.some(field => field.fieldTag === '046') //TODO expand for corp and conf
            if (!has046) {
              if (this.zero46 !== null){
                let f046 = this.build046()
                this.extraMarcStatements.push(f046)
              }
            }

          }
        },

        resetButton(){




          this.oneXX = ''
          this.oneXXParts = {}
          this.oneXXErrors = []
          this.oneXXResults = []
          this.oneXXResultsTimeout = null
          this.fourXX = ''
          this.fourXXParts = {}
          this.fourXXErrors = []
          this.fourXXResults = []
          this.fourXXResultsTimeout = null
          this.mainTitle = null
          this.mainTitleLccn = null
          this.mainTitleDate = null
          this.mainTitleNote = ''
          this.instanceURI = false
          this.statementOfResponsibility = null
          this.statementOfResponsibilityOptions = []
          this.buildHyphenated4xx = false
          this.hyphenated4xx = null
          this.zero46 = null
          this.tmpXML =false
          this.MARCXml =false
          this.MARCText =false
          this.MARClccn =false
          this.populatedValue = null
          this.showPreview = false
          this.extraMarcStatements = []
          this.add667 = false
          this.savedNARModalData = {}
          this.init(true)



        },

        async postNacoStub(){
          return null
            this.postStatus='posting'

            let results = await this.profileStore.postNacoStub(this.MARCXml,this.MARClccn)

            results.xml = results.xml.replace(/<marcxml:leader>/g,"\n<marcxml:leader>")
            results.xml = results.xml.replace(/\<\/marcxml:controlfield>/g,"</marcxml:controlfield>\n")
            results.xml = results.xml.replace(/\<\/marcxml:leader>/g,"</marcxml:leader>\n")
            results.xml = results.xml.replace(/\<\/marcxml:datafield>/g,"</marcxml:datafield>\n")
            results.xml = results.xml.replace(/\<\/marcxml:subfield>/g,"</marcxml:subfield>\n")
            this.tmpXML=results.xml
            if (results && results.pubResuts && results.pubResuts.msgObj && results.pubResuts.msgObj.errorMessage){
              this.tmpErrorMessage = results.pubResuts.msgObj.errorMessage
            }
            let type = "http://www.loc.gov/mads/rdf/v1#Name"
            if (results && results.pubResuts && results.pubResuts.status){
              if (this.oneXXParts.fieldTag == "100"){
                type = "http://www.loc.gov/mads/rdf/v1#PersonalName"
              }else if (this.oneXXParts.fieldTag == "110"){
                type = "http://www.loc.gov/mads/rdf/v1#CorporateName"
              }else if (this.oneXXParts.fieldTag == "111"){
                type = "http://www.loc.gov/mads/rdf/v1#ConferenceName"
              }else if (this.oneXXParts.fieldTag == "130"){
                type = "http://www.loc.gov/mads/rdf/v1#NameTitle"
              }else if (this.oneXXParts.fieldTag == "147"){
                type = "http://www.loc.gov/mads/rdf/v1#ConferenceName"
              }

              if (this.activeNARStubComponent.source.includes("expressionOf")){
                type = "http://id.loc.gov/ontologies/bibframe/Hub"
              }

              let useName = ''
              for (let key in this.oneXXParts){
                if (key.length==1){
                  // repeated subfields are joined with the delimiter, flatten them to plain text
                  useName = useName + splitRepeatedValue(this.oneXXParts[key]).join(' ') + ' '
                }
              }
              useName=useName.trim()
              // console.log(this.oneXXParts)
              // console.log(useName)
              let newUri = `http://id.loc.gov/authorities/names/n${results.lccn}`

              if (this.activeNARStubComponent.source.includes('contribution')){
                this.profileStore.setValueComplex(this.activeNARStubComponent.guid, null, this.activeNARStubComponent.propertyPath, newUri, useName, type, {}, this.oneXX)
              } else if (this.activeNARStubComponent.source.includes('expressionOf')){
                this.profileStore.setValueComplex(this.activeNARStubComponent.guid, null, this.activeNARStubComponent.propertyPath, newUri, useName, type, {}, this.oneXX)
              } else if (this.activeNARStubComponent.source.includes('subject')){
                let MARCKey = await utilsNetwork.returnMARCKey(results.pubResuts.postLocation)
                let component = [
                    {
                        "label": useName,
                        "uri": newUri,
                        "id": 0,
                        "type": type,
                        "complex": false,
                        "literal": false,
                        "marcKey": MARCKey.marcKey
                    }
                  ]

                  let pp = [
                      {
                          "level": 0,
                          "propertyURI": "http://id.loc.gov/ontologies/bibframe/subject"
                      },
                      {
                          "level": 1,
                          "propertyURI": "http://www.loc.gov/mads/rdf/v1#componentList"
                      },
                      {
                          "level": 2,
                          "propertyURI": "http://www.loc.gov/mads/rdf/v1#Topic"
                      }
                  ]

                this.profileStore.setValueSubject(this.activeNARStubComponent.guid, component, pp)
              }
              // componentGuid, fieldGuid, propertyPath, URI, label, type, nodeMap=null, marcKey=null
              this.newNarUri=results.pubResuts.postLocation
              this.postStatus='posted'
            }
        },

        close(event){


          if (this.postStatus != 'posted'){
            this.savedNARModalData.oneXX = this.oneXX
            this.savedNARModalData.fourXX = this.fourXX
            this.savedNARModalData.mainTitleNote = this.mainTitleNote
          }else{
            this.savedNARModalData = {}
            this.activeNARStubComponent = {}

            this.postStatus=='unposted'
            this.showPreview = false

          }

          this.showNacoStubCreateModal=false




        },

        /**
         * param authLabel = label being searched
         * param field = tag being searched
         * param rowIdx = the index for the extra row
         */
        async searchAuthLabel(authLabel,field, rowIdx=false){
          this.searching = true

          if (!rowIdx){
            rowIdx = '4XX-input-main'
          }

          // clear results for this row
          if (field=='4xx'){
            this.fourXXResults = this.fourXXResults.filter(item => item.rowIdx != rowIdx)
            // this.fourXXResults = []
          } else if (field=='5xx'){
            this.fiveXXResults = this.fiveXXResults.filter(item => item.rowIdx != rowIdx)
          }else{
            this.oneXXResults = this.oneXXResults.filter(item => item.rowIdx != rowIdx)
            // this.oneXXResults = []
          }


          if (!authLabel){
            this.searching = false
            return false
          }else if (authLabel.length<=2){
            this.searching = false
            return false
          }

          let results = await utilsNetwork.loadSimpleLookupKeyword('https://preprod-8080.id.loc.gov/authorities/names',authLabel,true)
          // console.log("search results",results)
          // $aFauré, Gabriel,$d1845-1924.$tBallades,$mpiano$nop. 19
          if (field=='1xx'){
            let exactMatches = this.findAuthExactMatch(results, authLabel)
            this.oneXXExactMatches = exactMatches
            // console.log("oneXXExactMatches", this.oneXXExactMatches)
          }
          let formatted = []
          for (let key of Object.keys(results)){
            if (key != 'metadata'){
              let toAdd = {name:results[key][0], uri:key}
              // console.log(results.metadata)
              // if they have a contribution count add that as well as more info just for future use
              if (results && results.metadata.values && results.metadata.values[key]&& results.metadata.values[key].contributions){
                toAdd.contributions = results.metadata.values[key].contributions
              }
              if (results && results.metadata.values && results.metadata.values[key]&& results.metadata.values[key].more){
                toAdd.more = results.metadata.values[key].more
              }

              // Dont add name titles
              if(toAdd.more && toAdd.more.rdftypes && toAdd.more.rdftypes.length>0 && toAdd.more.rdftypes.indexOf("NameTitle") >-1 ){
                continue
              }
              toAdd.variantMatch = this.matchVariant(toAdd.more.variantLabels, authLabel)
              formatted.push(toAdd)

            }
          }
          // console.log("formatted",formatted)
          // inject rowIdx in to formatted results
          formatted.map(item => item.rowIdx=rowIdx)

          if (field=='4xx'){
            // this.fourXXResults = formatted
            this.fourXXResults = [...new Set([...this.fourXXResults, ...formatted])]
          } else if (field=='5xx'){
            this.fiveXXResults = [...new Set([...this.fiveXXResults, ...formatted])]
          }else{
            // this.oneXXResults = formatted
            this.oneXXResults = [...new Set([...this.oneXXResults, ...formatted])]
          }
          this.searching = false
        },

        replace5XX(data){
          let newValue = data.more.marcKeys[0].slice(5)
          let idx = data.rowIdx
          let id = `extra-input-${idx}`
          let el = document.getElementById(id)
          el.value = newValue
          el.dispatchEvent(new Event('input', { bubbles: true })); // trigger the
        },

        checkOneXX(){
          this.oneXXErrors = []
          this.oneXX = this.oneXX.replace(/[‒‐—–―]/g, '-') // normalize different types of dashes to a standard hyphen




          if (this.oneXX.length<3){ return true}

          // check the auth label for a textmacro and update it
          let useTextMacros=this.preferenceStore.returnValue('--o-diacritics-text-macros')
          if (useTextMacros && useTextMacros.length>0){
            for (let m of useTextMacros){
              if (this.oneXX.indexOf(m.lookFor) > -1){
                this.oneXX = this.oneXX.replace(m.lookFor,m.replaceWith)
                this.searchValueLocal = this.oneXX
              }
            }
          }

          if (/[^0-9 #]/.test(this.oneXX.slice(3,5))){
            this.oneXXErrors.push("There's an invalid indicator for 1XX")
          }

          if (!/1[0-9]{2}/.test(this.oneXX.slice(0,3))){
            this.oneXXErrors.push(this.oneXX.slice(0,3) + " Invalid Tag")
            return false
          }

          let oneXXParts = this.oneXX.split(/[$‡ǂ|]/)
          if (oneXXParts.length>0){
            let fieldTag = oneXXParts[0].slice(0,3)

            let indicators = oneXXParts[0].slice(3,5)


            if (indicators.charAt(0) != ' ' && indicators.charAt(0) != '/' && indicators.charAt(0) != '#' && indicators.charAt(0) != '1' && indicators.charAt(0) != '2' && indicators.charAt(0) != '3' && indicators.charAt(0) != '0'){
              this.oneXXErrors.push("Invalid indicator character(s)")
            }
            if (indicators.charAt(1) != ' ' && indicators.charAt(1) != '/' && indicators.charAt(1) != '#' && indicators.charAt(1) != '1' && indicators.charAt(1) != '2' && indicators.charAt(1) != '3' && indicators.charAt(1) != '0'){
              if (this.oneXXErrors.indexOf("Invalid indicator character(s)") == -1){
                this.oneXXErrors.push("Invalid indicator character(s)")
              }
            }
            this.oneXXParts = {}
            let dollarParts = oneXXParts.slice(1)

            let dollarKey = {}

            for (let dp of dollarParts){

              let subfield = dp.slice(0,1)
              let value = dp.slice(1)
              if (dollarKey[subfield]){
                dollarKey[subfield] = dollarKey[subfield] + REPEATED_VALUE_DELIMITER + value.trim()
              }else{
                dollarKey[subfield] = value.trim()
              }


              // console.log(dollarKey)
            }
            dollarKey.fieldTag = fieldTag
            dollarKey.indicators = indicators.replace(/[#]/g,' ')

            this.oneXXParts = dollarKey
            // console.log("dollarKey",dollarKey)
            let authLabel = ""
            for (let labelKey of ['a','b','c','q','d','g','t']){
              if (dollarKey[labelKey]){
                // repeated subfields are stored joined with the delimiter, flatten them to plain text
                authLabel = authLabel + ' ' + splitRepeatedValue(dollarKey[labelKey]).join(' ')
              }
            }

            authLabel = authLabel.replace(/  +/g, ' ').trim()

            if (dollarKey.a){
              window.clearTimeout(this.oneXXResultsTimeout)
              this.oneXXResultsTimeout = window.setTimeout(()=>{
                this.searchAuthLabel(authLabel,'1xx')
              },500)

            }

            if (dollarKey.d){

              let lifeDates = []
              if (dollarKey.d.includes(":")){
                let temp = dollarKey.d.replace(":", "")
                lifeDates  = temp.split('-')
              } else {
                lifeDates  = dollarKey.d.split('-')
              }

              // if the first part is empty, or starts with a YYYY build the 046, otherwise don't
              let dateCheck = /^[0-9]{4}/.test(lifeDates[0]) || lifeDates[0] == ""

              if (!dateCheck){
                this.zero46 = {}
              } else {
                // Personal Name 100
                if (lifeDates.length>1 && (fieldTag == '100' || fieldTag == 100)){
                  this.zero46 = {}
                  this.zero46.f = lifeDates[0]
                  if (lifeDates[1].trim().length>0){
                    this.zero46.g = lifeDates[1]
                  }

                }
                if (lifeDates.length==1 && (fieldTag == '100' || fieldTag == 100)){
                  this.zero46 = {}
                  this.zero46.f = lifeDates[0]
                }
                // Corporate Name 110
                if (lifeDates.length>1 && (fieldTag == '110' || fieldTag == 110)){
                  this.zero46 = {}
                  this.zero46.q = lifeDates[0]
                  if (lifeDates[1].trim().length>0){
                    this.zero46.r = lifeDates[1]
                  }

                }
                if (lifeDates.length==1 && (fieldTag == '110' || fieldTag == 110)){
                  this.zero46 = {}
                  this.zero46.s = lifeDates[0]
                }
                // Conf Name 111
                if (lifeDates.length>1 && (fieldTag == '111' || fieldTag == 111)){
                  this.zero46 = {}
                  this.zero46.s = lifeDates[0]
                  if (lifeDates[1].trim().length>0){
                    this.zero46.t = lifeDates[1]
                  }
                }
                if (lifeDates.length==1 && (fieldTag == '111' || fieldTag == 111)){
                  this.zero46 = {}
                  this.zero46.s = lifeDates[0]
                }
              }
            }

            if (dollarKey.t){ // Name titles don't get 046 for the person
              let row = this.extraMarcStatements.map((e) => e.fieldTag).indexOf('046')
              if (row && row >= 0){
                this.extraMarcStatements.splice(row, 1);
              }
              this.zero46 = {}
            }

            if (this.zero46 && Object.keys(this.zero46).length > 0){

              window.setTimeout(()=>{
                this.rebuild046()
              },10)

            }else{

              // not really nessary


            }

            if (dollarKey.a){
              // Check for compound last names: hyphenated ("Jacobsen-Smith, Alejandro") or spaced ("Jacobsen Smith, Alejandro")
              // Aguirre Rodríguez, Julio, $d 1966-
              let isHyphenated = /[A-Za-zÀ-ž]+\-[A-Za-zÀ-ž]+/.test(dollarKey.a)
              let isSpacedCompound = !isHyphenated && /[A-Za-zÀ-ž]+ [A-Za-zÀ-ž]+,/.test(dollarKey.a)

              if (isHyphenated || isSpacedCompound){
               let separator = isHyphenated ? '-' : ' '
               // the swap needs a "Surname, Forename" shape, a hyphenated corporate name like "Austria-Hungary." has no forename to swap
               if (dollarKey.a.split(',')[0] && dollarKey.a.split(',')[1] && dollarKey.a.split(',')[1].trim()){
                let compoundParts = dollarKey.a.split(',')[0].split(separator)
                if (compoundParts.length == 2){
                  let trailingSeparator = isHyphenated ? separator : ''
                  let newDollarA = `${compoundParts[1]}, ${dollarKey.a.split(',')[1].trim()} ${compoundParts[0]}${trailingSeparator}`
                  let compound4xx = {}
                  for (let partKey of Object.keys(dollarKey)){
                    compound4xx[partKey] = dollarKey[partKey]
                  }
                  compound4xx.a = newDollarA

                  // turn it into a 4xx
                  compound4xx.fieldTag = compound4xx.fieldTag.split('');
                  compound4xx.fieldTag[0] = '4';
                  compound4xx.fieldTag = compound4xx.fieldTag.join('');
                  let subfields = ""
                  for (let key in compound4xx){
                    if (key.length==1){
                      // repeated subfields are joined with the delimiter, emit each as its own $x
                      for (let v of splitRepeatedValue(compound4xx[key])){
                        if (key == 'd'){
                          subfields = subfields.trim() + ', $'+key+' '+v + ' '
                        } else {
                          subfields = subfields + '$'+key+' '+v + ' '
                        }
                      }
                    }
                  }
                  compound4xx.preview = `${compound4xx.fieldTag} ${compound4xx.indicators.replace(/\s/g,'#')} ${subfields}`
                  this.hyphenated4xx = compound4xx
                  this.buildHyphenated4xx = true

                  if (this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')){
                    // if there isn't a 4xx field already in advanced mode
                    if (this.extraMarcStatements.length > 0){

                      // remove all the 4xx fields from extraMarcStatements that are autoGenerated
                      this.extraMarcStatements = this.extraMarcStatements.filter(field => !(field.fieldTag.startsWith("4") && field.autoGenerated));

                      this.extraMarcStatements.push({
                        fieldTag: compound4xx.fieldTag,
                        indicators: compound4xx.indicators.replace(/\s/g,'#'),
                        value: subfields,
                        autoGenerated: true,
                      })

                      }
                  }
                }

               }

              }

            }





          }else{

            errors.push("Bad 1XX")
          }

          let count = (this.oneXX.match(/\$a/g) || []).length;
          if (count == 0){
            this.oneXXErrors.push("No Subfield $a entered for 1XX")
          }





        },

        /**
         *
         * @param target = The row data for additional 4XX fields
         * @param rowIdx = the index for the extra row
         */
        checkFourXX(target=false, rowIdx=false){
          if (!target) { target = this.fourXX }
          else { target = `${target.fieldTag}${target.indicators}${target.value}` }
          this.fourXXErrors = []
          target = target.replace(/[‒‐—–―]/g, '-') // normalize different types of dashes to a standard hyphen

          if (target.length<3){ return true }

          // check the auth label for a textmacro and update it
          let useTextMacros=this.preferenceStore.returnValue('--o-diacritics-text-macros')
          if (useTextMacros && useTextMacros.length>0){
            for (let m of useTextMacros){
              if (target.indexOf(m.lookFor) > -1){
                target = target.replace(m.lookFor,m.replaceWith)
                this.searchValueLocal = target
              }
            }
          }

          if (/[^0-9 #]/.test(target.slice(3,5))){
            this.fourXXErrors.push("There's an invalid indicator for 4XX")
          }

          if (!/[45][0-9]{2}/.test(target.slice(0,3))){
            this.fourXXErrors.push(target.slice(0,3) + " invalid tag")
            return false
          }

          let fourXXParts = target.split(/[$‡ǂ|]/)
          if (fourXXParts.length>0){

            let fieldTag = fourXXParts[0].slice(0,3)

            let indicators = fourXXParts[0].slice(3,5)

            if (indicators.charAt(0) != ' ' && indicators.charAt(0) != '/' && indicators.charAt(0) != '#' && indicators.charAt(0) != '1' && indicators.charAt(0) != '2' && indicators.charAt(0) != '3' && indicators.charAt(0) != '0'){
              this.fourXXErrors.push("Invalid indicator character(s)")
            }
            if (indicators.charAt(1) != ' ' && indicators.charAt(1) != '/' && indicators.charAt(1) != '#' && indicators.charAt(1) != '1' && indicators.charAt(1) != '2' && indicators.charAt(1) != '3' && indicators.charAt(1) != '0'){
              if (this.fourXXErrors.indexOf("Invalid indicator character(s)") == -1){
                this.fourXXErrors.push("Invalid indicator character(s)")
              }
            }

            if (target.startsWith("4") && !rowIdx){
              this.fourXXParts = {}
            } else if (target.startsWith("5")){
              this.fiveXXParts = {}
            }

            let dollarParts = fourXXParts.slice(1)

            let dollarKey = {}

            for (let dp of dollarParts){

              let subfield = dp.slice(0,1)
              let value = dp.slice(1)
              if (dollarKey[subfield]){
                dollarKey[subfield] = dollarKey[subfield] + REPEATED_VALUE_DELIMITER + value.trim()
              }else{
                dollarKey[subfield] = value.trim()
              }



            }
            dollarKey.fieldTag = fieldTag
            dollarKey.indicators = indicators.replace(/[#]/g,' ')


            if (target.startsWith("4") && !rowIdx){
              this.fourXXParts = dollarKey
            } else if (target.startsWith("5")){
              this.fiveXXParts = dollarKey
            }
            let authLabel = ""
            for (let labelKey of ['a','b','c','q','d','g','t']){
              if (dollarKey[labelKey]){
                // repeated subfields are stored joined with the delimiter, flatten them to plain text
                authLabel = authLabel + ' ' + splitRepeatedValue(dollarKey[labelKey]).join(' ')
              }
            }

            authLabel = authLabel.replace(/  +/g, ' ').trim()

            if (dollarKey.a){
              window.clearTimeout(this.fourXXResultsTimeout)
              this.fourXXResultsTimeout = window.setTimeout(()=>{
                if (target.startsWith('4')){
                  this.searchAuthLabel(authLabel,'4xx', rowIdx)
                } else {
                  this.searchAuthLabel(authLabel,'5xx', rowIdx)
                }
              },500)

            }


            // if (this.fourXXParts && this.fourXXParts.a){
            //   if (this.profileStore.isLatin(this.fourXXParts.a) === false){
            //     this.add667 = true

            //     // if there isn't a 667 field already in advenced mode
            //     if (this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode') && this.extraMarcStatements.length > 0){
            //       let found667 = false
            //       for (let field of this.extraMarcStatements){
            //         if (field.fieldTag == '667'){
            //           found667 = true
            //           break
            //         }
            //       }
            //       if (!found667){
            //         this.extraMarcStatements.push({
            //           fieldTag: '667',
            //           indicators: '##',
            //           value: "$a Non-Latin script references not evaluated."
            //         })
            //       }
            //     }

            //   }else if (this.profileStore.isLatin(this.fourXXParts.a) === true){
            //     this.add667 = false
            //   }

            // }



          }else{

            errors.push("Bad 4XX")
          }

          let count = (target.match(/\$a/g) || []).length;
          if (count == 0){
            this.fourXXErrors.push("No Subfield a entered for 4XX")
          }
        },

        set1xxFromSearchString(lastComplexLookupString){

          // Check if oneXX already has a valid tag+indicators prefix (e.g. "10010", "1001 ", "110##")
          let existingPrefix = this.oneXX.match(/^1\d{2}[0-9# ]{2}/)
          if (existingPrefix) {
            this.oneXX = existingPrefix[0] + '$a ' + lastComplexLookupString
          } else {
            this.oneXX = '1XX##$a ' + lastComplexLookupString
          }

        },
        addRow(){

          this.extraMarcStatements.push({
            fieldTag: '',
            indicators: '##',
            value: '$a',
            subfields: {

            }
          })

          this.$nextTick(()=>{
            document.getElementsByClassName('extra-marc-tag')[document.getElementsByClassName('extra-marc-tag').length-1].focus()
          })

        },

        removeRow(event,row){
          this.extraMarcStatements.splice(row, 1);
        },



        runMacroExpressMacro(event){

          for (let macro of this.diacriticUseValues){
                if (event.code == macro.code && event.ctrlKey == macro.ctrlKey && event.altKey == macro.altKey && event.shiftKey == macro.shiftKey){
                  // console.log("run this macro", macro)
                  let insertAt = event.target.value.length

                  if (event.target && event.target.selectionStart){
                    insertAt=event.target.selectionStart
                  }
                  let inputV
                  if (event.target){
                    inputV = event.target
                  }else{
                    console.warn("ERROR: Field not found")
                    return false
                  }
                  if (!macro.combining){
                    // there is behavior where if it is a digit shortcut the numerial is still sent
                    // so if thats the case remove the last digit from the value
                    if (event.code.includes('Digit')){
                      // if it is in fact a digit char then remove it
                      if (inputV.value.charAt(insertAt) == event.code.replace('Digit','')){
                        // remove the last char
                        // inputV.value = inputV.value.slice(0, -1);
                        inputV.value = inputV.value.slice(0,insertAt) + inputV.value.slice(insertAt)
                        this.searchValueLocal = inputV.value
                        // this.doSearch()

                      }
                    }
                    // same for euqal key
                    if (event.code == 'Equal'){
                      if (inputV.value.charAt(inputV.value.length-1) == '='){
                        // remove the last char
                        // inputV.value = inputV.value.slice(0, -1);
                        inputV.value = inputV.value.slice(0,insertAt) + inputV.value.slice(insertAt)
                        this.searchValueLocal = inputV.value
                        // this.doSearch()
                      }
                    }
                    // same for Backquote key

                    if (event.code == 'Backquote'){
                      if (inputV.value.charAt(inputV.value.length-1) == '`'){
                        // remove the last char
                        // inputV.value = inputV.value.slice(0, -1);
                        inputV.value = inputV.value.slice(0,insertAt) + inputV.value.slice(insertAt)
                        this.searchValueLocal = inputV.value
                        // this.doSearch()
                      }
                    }
                    // it is not a combining unicode char so just insert it into the value
                    if (inputV.value){
                      // inputV.value=inputV.value+macro.codeEscape
                      inputV.value = inputV.value.substring(0, insertAt) + macro.codeEscape + inputV.value.substring(insertAt);
                      this.searchValueLocal = inputV.value
                      if (insertAt){
                        this.$nextTick(()=>{
                          inputV.setSelectionRange(insertAt+1,insertAt+1)
                          this.$nextTick(()=>{
                            inputV.focus()
                            // this.doSearch()
                          })
                        })
                      }else{
                          this.$nextTick(()=>{
                            inputV.focus()
                          })
                      }
                    }else{
                      inputV.value = macro.codeEscape
                      this.searchValueLocal = inputV.value
                    }


                  }else{


                    // same for Backquote key

                    if (event.code == 'Backquote'){

                      if (inputV.value.charAt(inputV.value.length-1) == '`'){
                        // remove the last char
                        inputV.value = inputV.value.slice(0, -1);
                        this.searchValueLocal = inputV.value
                        // this.doSearch()
                      }

                      }


                      // little cheap hack here, on macos the Alt+9 makes ª digits 1-0 do this with Alt+## but we only
                      // have one short cut that uses Alt+9 so just remove that char for now
                      inputV.value=inputV.value.replace('ª','')

                      inputV.value = inputV.value.substring(0, insertAt) + macro.codeEscape + inputV.value.substring(insertAt);
                      // inputV.value=inputV.value+macro.codeEscape

                      inputV.setSelectionRange(insertAt+1,insertAt+1)
                      inputV.focus()


                      if (insertAt){
                      this.$nextTick(()=>{
                        inputV.setSelectionRange(insertAt+1,insertAt+1)
                        this.searchValueLocal = inputV.value
                        this.$nextTick(()=>{
                          inputV.focus()
                        })

                      })
                      }else{

                        this.$nextTick(()=>{
                          inputV.focus()
                        })

                      }
                  }

                  event.preventDefault()
                  event.stopPropagation()
                  return false
                }
              }



        },

        keyup(event){

          // text macros
          let useTextMacros=this.preferenceStore.returnValue('--o-diacritics-text-macros')
          if (useTextMacros && useTextMacros.length>0){
            for (let m of useTextMacros){
              if (event.target.value.indexOf(m.lookFor) > -1){
                event.target.value = event.target.value.replace(m.lookFor,m.replaceWith)
                this.searchValueLocal = event.target.value
                let extraIdx = event.target.id.split("-").at(-1)
                this.extraMarcStatements[extraIdx].value = event.target.value
              }
            }
          }


          if (event.target.tagName.toLowerCase() === 'textarea') {
            // Reset height to 'auto' to ensure scrollHeight is calculated correctly,
            // allowing the textarea to shrink if content is removed.
            event.target.style.height = 'auto';
            event.target.style.height = (event.target.scrollHeight + 2) + 'px';
          }

        },

        keydown(event){

          // This mode is they press Crtl+e to enter diacritic macro mode, so they did that on the last kedown and now we need to act on the next keystroke and interpret it as a macro code
          if (this.nextInputIsVoyagerModeDiacritics){
              // they are pressing shift in about to press antoher macro shrotcut
              if (event.key == 'Shift'){
                return false
              }

              if (this.diacriticPacks.voyager[event.code]){
                let useMacro
                for (let macro of this.diacriticPacks.voyager[event.code]){
                  if (macro.shiftKey == event.shiftKey){
                    useMacro = macro
                    break
                  }
                }

                let inputV = event.target
                let insertAt = event.target.value.length
                if (event.target && event.target.selectionStart){
                  insertAt=event.target.selectionStart
                }

                if (!useMacro.combining){
                // it is not a combining unicode char so just insert it into the value
                  if (inputV.value){
                    // inputV.value=inputV.value+useMacro.codeEscape
                    inputV.value = inputV.value.substring(0, insertAt) + useMacro.codeEscape + inputV.value.substring(insertAt);
                  }else{
                    inputV.value = useMacro.codeEscape
                  }
                  this.searchValueLocal = inputV.value
                }else{
                      // inputV.value=inputV.value+useMacro.codeEscape
                      inputV.value = inputV.value.substring(0, insertAt) + useMacro.codeEscape + inputV.value.substring(insertAt);
                      this.searchValueLocal = inputV.value
                }

                if (insertAt){
                this.$nextTick(()=>{
                  inputV.setSelectionRange(insertAt+1,insertAt+1)
                  this.searchValueLocal = inputV.value
                  this.$nextTick(()=>{
                    inputV.focus()
                  })

                })
                }else{
                  this.$nextTick(()=>{
                    inputV.focus()
                  })
                }
              }
              // turn off mode
              this.nextInputIsVoyagerModeDiacritics  =false
              event.target.style.removeProperty('background-color')
              event.preventDefault()
              return false
          }
          // all macros use the ctrl key
          if (event.ctrlKey == true){
            if (this.diacriticUse.length>0){
              for (let macro of this.diacriticUseValues){
                if (event.code == macro.code && event.ctrlKey == macro.ctrlKey && event.altKey == macro.altKey && event.shiftKey == macro.shiftKey){
                  // console.log("run this macro", macro)
                  event.preventDefault()
                  this.runMacroExpressMacro(event)
                  return false

                }
              }
            }

          // they are entering into voyager diacritic mode
            if (event.code == 'KeyE'){
              if (!this.preferenceStore.returnValue('--b-diacritics-disable-voyager-mode')){
                event.target.style.backgroundColor="chartreuse"
                this.nextInputIsVoyagerModeDiacritics = true
                event.preventDefault()
                return false
              }

            }

            //

          }
        },

        build046(){
          console.log("build046", this.zero46)
          let f046 = {
            fieldTag: '046',
            indicators: '##',
            value: ''
          }

          if (this.getOneXXtag() == '100'){
            if (this.zero46 && this.zero46.f ){
              f046.value = `$f ${this.zero46.f}`
            }
            if (this.zero46 && this.zero46.g){
              f046.value = f046.value + ` $g ${this.zero46.g}`
            }
          } else if (this.getOneXXtag() == '110'){
            if (this.zero46 && this.zero46.q ){
              f046.value = `$q ${this.zero46.q}`
            }
            if (this.zero46 && this.zero46.r){
              f046.value = f046.value + ` $r ${this.zero46.r}`
            }
          }else if (this.getOneXXtag() == '111'){
            if (this.zero46 && this.zero46.s ){
              f046.value = `$s ${this.zero46.s}`
            }
            if (this.zero46 && this.zero46.t){
              f046.value = f046.value + ` $t ${this.zero46.t}`
            }
          }
          if (f046.value != ''){
            f046.value = f046.value + ` $2 edtf`
          }

          return f046
        },


        async presetChange(event){
          if (event.target.value == 'home'){return true}
          let OnexxPart = null
          let FourxxPart = null
          if (event.target.value.indexOf("and")>-1){
            OnexxPart = event.target.value.split("and ")[0]
            FourxxPart = event.target.value.split("and ")[1]
          }else{
            OnexxPart = event.target.value
          }

          // if the BCP has been added, maintain the preferred indicator
          if (this.fourXX.includes("$7")){
            if (FourxxPart.startsWith(430)){
              FourxxPart = FourxxPart.slice(0, 3) + this.fourXX.slice(3, 4) + FourxxPart.slice(4, 5)
            } else {
              FourxxPart = FourxxPart.slice(0, 3) + FourxxPart.slice(3, 4) + this.fourXX.slice(4, 5)
            }
          }

          if (OnexxPart){
            if (this.oneXX.indexOf("$a")>-1){
              this.oneXX = OnexxPart + "$a"+ this.oneXX.split("$a")[1]
            }else if (this.oneXX.indexOf("‡a")>-1){
              this.oneXX = OnexxPart + "‡a"+ this.oneXX.split("‡a")[1]
            }else if (this.oneXX.indexOf("ǂa")>-1){
              this.oneXX = OnexxPart + "ǂa"+ this.oneXX.split("ǂa")[1]
            }else{
              this.oneXX = OnexxPart + "$a"
            }
            this.checkOneXX()
          }

          if (FourxxPart){
            if (this.fourXX.indexOf("$a")>-1){
              this.fourXX = FourxxPart + "$a"+ this.fourXX.split("$a")[1]
            }else if (this.fourXX.indexOf("‡a")>-1){
              this.fourXX = FourxxPart + "‡a"+ this.fourXX.split("‡a")[1]
            } else if (this.fourXX.indexOf("ǂa")>-1){
              this.fourXX = FourxxPart + "ǂa"+ this.fourXX.split("ǂa")[1]
            }else{
              this.fourXX = FourxxPart + "$a"
            }
            this.checkFourXX()
          }


          window.setTimeout(()=>{
            this.rebuild046()
          },10)



          window.setTimeout(()=>{
            event.target.value = 'home'
          },500)

        },


        rebuild046(){

          // rebuild 046 if $d is present
          if (this.oneXX.includes("$d")){
            let tmp046 = this.build046()

            // Delete the existing 046
            let existing046 = false
            for (let idx in this.extraMarcStatements){
              let tmp = this.extraMarcStatements[idx]
              if (tmp.fieldTag == '046'){
                existing046 = idx
              }
            }

            if (tmp046.value != ""){
              if (existing046){
                if (this.getOneXXtag() == '151'){ // if it would be empty don't add it
                  this.extraMarcStatements.splice(existing046, 1)
                  this.zero46 = {}
                  return
                }
                this.extraMarcStatements[existing046] = tmp046
              } else {
                if (this.getOneXXtag() == '151'){
                  this.zero46 = {}
                  return
                }
                this.extraMarcStatements.push(tmp046)
              }
            } else if (existing046){ // remove the exising 046
              this.extraMarcStatements.splice(existing046, 1)
              return
            }
          }


        },

        async transliterateChange(event){

          let reSetTimer = ()=>{
            window.setTimeout(()=>{
              event.target.value = 'home'
            },1000)
          }

          if (event.target.value == 'home'){return true}

          let lang = event.target.value.split("-")[0]
          let dir = event.target.value.split("-")[1]


          if (dir == 's2r'){
            let fourXXATrans = JSON.parse(JSON.stringify(this.fourXXParts))

            if (!fourXXATrans || !fourXXATrans.a){ reSetTimer(); return false }
            if (fourXXATrans.a && fourXXATrans.a.trim().length==0){ reSetTimer();  return false}

            if (fourXXATrans.a){
              fourXXATrans.a = await utilsNetwork.scriptShifterRequestTrans(lang,fourXXATrans.a,null,dir)
              if (fourXXATrans.a && fourXXATrans.a.output){
                fourXXATrans.a = fourXXATrans.a.output
              }
            }

            let oneXXString = ""
            if (fourXXATrans.fieldTag){
              oneXXString = "1" + fourXXATrans.fieldTag.charAt(1)+ fourXXATrans.fieldTag.charAt(2)
            }
            if (fourXXATrans.indicators){
              oneXXString = oneXXString + fourXXATrans.indicators.replace(/[\s]/g,'#')
            }

            let subfields = Object.keys(fourXXATrans).filter((v)=>{ return (v.length==1)}).sort()
            for (let field of subfields){
              for (let v of splitRepeatedValue(fourXXATrans[field])){
                oneXXString = oneXXString + '$'+field+v
              }
            }

            this.oneXX = oneXXString
          }else{

            let oneXXATrans = JSON.parse(JSON.stringify(this.oneXXParts))
            if (oneXXATrans.a && oneXXATrans.a.trim().length==0){
              // Don't do anything, there is nothing to transliterate
              return false
            }

            if (oneXXATrans.a){
              oneXXATrans.a = await utilsNetwork.scriptShifterRequestTrans(lang,oneXXATrans.a,null,dir)
              if (oneXXATrans.a && oneXXATrans.a.output){
                oneXXATrans.a = oneXXATrans.a.output
              }
            }

            let fourXXString = ""
            if (oneXXATrans.fieldTag){
              fourXXString = "4" + oneXXATrans.fieldTag.charAt(1)+ oneXXATrans.fieldTag.charAt(2)
            }
            if (oneXXATrans.indicators){
              fourXXString = fourXXString + oneXXATrans.indicators.replace(/[\s]/g,'#')
            }

            let subfields = Object.keys(oneXXATrans).filter((v)=>{ return (v.length==1)}).sort()
            for (let field of subfields){
              for (let v of splitRepeatedValue(oneXXATrans[field])){
                fourXXString = fourXXString + '$'+field+v
              }
            }

            this.fourXX = fourXXString


            this.checkOneXX()
            this.checkFourXX()
          }

          // 400  $a강민, 건$d1990
          // let transValue = await utilsNetwork.scriptShifterRequestTrans(options.lang,fieldValue[0].value,null,options.dir)



          // console.log(event.target.value)
          reSetTimer()



        },


        transliterateOptions(){

          let options = []
          for (let key in this.scriptShifterOptions){



            if (this.scriptShifterOptions[key].s2r){
              let label =  '4xx -> 1xx: '
              let dir='s2r'
              label = label + this.scriptShifterOptions[key].label
              options.push({
                label: label,
                dir: dir,
                key:key
              })

            }

            if (this.scriptShifterOptions[key].r2s){
              let label = '1xx -> 4xx: '
              let dir='r2s'
              label = label + this.scriptShifterOptions[key].label
              options.push({
                label: label,
                dir: dir,
                key:key
              })
            }
          }
          // console.log(options)
          return options

        },


        storeBeforeClosing(){
          // put the onexx and four xx into a var for next time if they havent posted it yet
          if (this.postStatus != 'posted'){
            this.savedNARModalData.oneXX = this.oneXX
            this.savedNARModalData.fourXX = this.fourXX
            this.savedNARModalData.mainTitleNote = this.mainTitleNote
            this.savedNARModalData.extraMarcStatements = this.extraMarcStatements
          }else{
            this.savedNARModalData = {}
          }
        },


        async init(resetMode){
          this.tmpXML=false
          this.tmpErrorMessage=false
          this.mainTitle = this.profileStore.nacoStubReturnMainTitle()
          this.mainTitleLccn = this.profileStore.nacoStubReturnLCCN()
          this.mainTitleDate = this.profileStore.nacoStubReturnDate()
          this.statementOfResponsibility = this.profileStore.nacoStubReturnSoR()
          this.statementOfResponsibilityOptions = []
          this.instanceURI =  this.profileStore.nacoStubReturnInstanceURI()
          this.field245 = this.profileStore.nacoStubReturn245()

          this.newLccn = await utilsNetwork.nacoLccn()
          if (this.newLccn) {
              this.profileStore.logEvent('NACO_LCCN_ISSUED', { metadata: [this.newLccn] })
          }

          // get language information from record
          let nonLatin = this.profileStore.returnAllNonLatinLiterals()
          for (let item of nonLatin){
            let lang = item.lang
            if (lang && lang.includes("ja-")){ lang = "ja" }
            if (lang?.includes("zxx")){ continue }

            if (lang?.includes("-")){
              let l = lang.split("-")[0]
              if ( l in this.langs ){
                this.langs[l] += 1
              } else {
                this.langs[l] = 2
              }
            }

            if (lang in this.langs){
              this.langs[lang] = this.langs[lang] + 1
            } else {
              this.langs[lang] = 1
            }
          }

          if (Object.keys(this.langs).length > 0){
            this.selectedBcp = Object.keys(this.langs).reduce((a,b) => this.langs[a] > this.langs[b] ? a : b)
          }

          // Check if the record might be a CIP
          let isCip = this.profileStore.checkCip()

          if (this.statementOfResponsibility && (this.activeNARStubComponent.source && this.activeNARStubComponent.source != 'subject')){
            if (isCip){
              this.mainTitleNote = "CIP title page (" + this.statementOfResponsibility  + ")"
            }
            else {
              this.mainTitleNote = "title page (" + this.statementOfResponsibility  + ")"
            }
          }

          if (this.statementOfResponsibility && (this.activeNARStubComponent.source && this.activeNARStubComponent.source == 'subject')){
            let startPos = null
            let endPos = null
            let name = this.lastComplexLookupString
            if (name.includes(",")){
              name = name.split(",").slice(0, 2)
              name = name.reverse()
              name = name.join(" ")
            }

            let _245 = this.field245.subA + " " + this.field245.subB + " " + this.field245.subC
            let lower245 = _245.toLocaleLowerCase()
            let lowername = name.toLocaleLowerCase().trim()
            if (lower245.includes(lowername)){
              startPos = lower245.indexOf(lowername)
              endPos = startPos + name.length
            }

            if (startPos && endPos){
              if (isCip){
                this.mainTitleNote = "CIP title page (" + _245.slice(startPos, endPos).trim() + ")"
              } else {
                this.mainTitleNote = "title page (" + _245.slice(startPos, endPos).trim() + ")"
              }
            }
          }

          this.statementOfResponsibilityOptions = this.splitSor(this.statementOfResponsibility)

          let addingDefaultExtraMarcStatements = false

          if (this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')){

            if (!this.savedNARModalData.extraMarcStatements){
              // we are going to add the 670 as an extrMarcStatements
              let f670 = {
                fieldTag: '670',
                indicators: '##',
                value: `$a ${this.mainTitle}, ${this.mainTitleDate}:`
              }
              if (this.mainTitleNote!=''){
                f670.value = f670.value + ` $b ${this.mainTitleNote}`
              } else {
                f670.value = f670.value + ' $b ()'
              }
              if (this.instanceURI){
                f670.u = this.instanceURI
                f670.value = f670.value + ` $u ${this.instanceURI}`
              }
              // if (this.mainTitleLccn){
              //   f670.w = this.mainTitleLccn
              //   f670.value = f670.value + ` $w (DLC)${this.mainTitleLccn}`
              // }
              this.extraMarcStatements.push(f670)

              addingDefaultExtraMarcStatements = true

            }else{
              this.extraMarcStatements = this.savedNARModalData.extraMarcStatements
            }

          }
          if (this.savedNARModalData.oneXX){
            this.oneXX = this.savedNARModalData.oneXX
            this.checkOneXX()
          }
          if (this.savedNARModalData.fourXX){
            this.fourXX = this.savedNARModalData.fourXX
            this.checkFourXX()
          }
          if (this.savedNARModalData.mainTitleNote){
            this.mainTitleNote = this.savedNARModalData.mainTitleNote
          }

          if (this.lastComplexLookupString.trim() != ''){
            const yearMatch = this.lastComplexLookupString.match(/(\d{4})/)
            if (yearMatch) {
              // Only insert if not already preceded by $d, and there isn't already a $d,
              const year = yearMatch[1]
              const idx = this.lastComplexLookupString.indexOf(year)
              if (!this.lastComplexLookupString.includes("$d") && idx > 0 && !/\$d\s*$/.test(this.lastComplexLookupString.slice(0, idx))) {
                this.lastComplexLookupString =
                  this.lastComplexLookupString.slice(0, idx) +
                  ' $d ' +
                  this.lastComplexLookupString.slice(idx)
              }
            }

            this.oneXX = '1XX##$a'+this.lastComplexLookupString
            this.checkOneXX()
          }


          this.populatedValue = this.profileStore.nacoStubReturnPopulatedValue(this.profileStore.activeNARStubComponent.guid)
          // console.log("populatedValue",this.populatedValue)
          if (this.populatedValue && this.populatedValue.marcKey && !resetMode){

            // we never want 7xx so replace it
            if (this.populatedValue.marcKey.startsWith("7")){
              this.populatedValue.marcKey = this.populatedValue.marcKey.replace("7","1")
            }

            // strip out the $e or $4 subfields only (not everything after)
            this.populatedValue.marcKey = this.populatedValue.marcKey.replace(/\$e[^$]*/g, '')
            this.populatedValue.marcKey = this.populatedValue.marcKey.replace(/\$4[^$]*/g, '')

            // remove $6 subfield content but keep any following subfield (e.g., $6880-05$a becomes $a)
            this.populatedValue.marcKey = this.populatedValue.marcKey.replace(/\$6[^$]+(\$|$)/g, '$1')

            // remove trailing period unless it follows an initial (single uppercase letter)
            if (this.populatedValue.marcKey.endsWith('.') && !/\s[A-Z]\.$/.test(this.populatedValue.marcKey)) {
              this.populatedValue.marcKey = this.populatedValue.marcKey.slice(0, -1)
            }

            // Make sure the string doesn't end with a comma
            if (this.populatedValue.marcKey.at(-1) == ','){
              this.populatedValue.marcKey = this.populatedValue.marcKey.slice(0, -1)
            }

            this.oneXX = this.populatedValue.marcKey
            this.checkOneXX()

            // if marcKey4xx is populated use it for fourXX
            if (this.populatedValue.marcKey4xx){
              let possible4xx = this.populatedValue.marcKey4xx
              // it will look like this: 8801 $6700-06/$1$a西谷拓哉,$c弁護士

              // if possible4xx starts with '8' and marcKey starts with '1', transform to 4xx
              if (possible4xx.startsWith('8') && this.populatedValue.marcKey.startsWith('1')) {
                possible4xx = '4' + this.populatedValue.marcKey[1] + this.populatedValue.marcKey[2] + this.populatedValue.marcKey[3] + possible4xx.slice(4)
              }

              // strip out the $e or $4 subfields only (not everything after)
              possible4xx = possible4xx.replace(/\$e[^$]*/g, '')
              possible4xx = possible4xx.replace(/\$4[^$]*/g, '')
              possible4xx = possible4xx.replace(/\$1[^$]*/g, '')


              // remove $6 subfield content but keep any following subfield (e.g., $6880-05$a becomes $a)
              possible4xx = possible4xx.replace(/\$6[^$]+(\$|$)/g, '$1')

              // remove trailing period unless it follows an initial (single uppercase letter)
              if (possible4xx.endsWith('.') && !/\s[A-Z]\.$/.test(possible4xx)) {
                possible4xx = possible4xx.slice(0, -1)
              }

              // Make sure the string doesn't end with a comma
              if (possible4xx.at(-1) == ',') {
                possible4xx = possible4xx.slice(0, -1)
              }

              this.fourXX = possible4xx
              this.checkFourXX()


            }



          }

          let current = window.localStorage.getItem('marva-scriptShifterOptions')

          if (current){
            current = JSON.parse(current)
          }else{
            current = {}
          }

          if (this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode') && addingDefaultExtraMarcStatements){

            // add the 046 if this is the first time we are populating the extraMarcStatements
            if (this.zero46 !== null){
              let f046 = this.build046()
              this.extraMarcStatements.push(f046)
            }


          }



          // for (let x in this.scriptshifterLanguages){
          //   if (this.scriptshifterLanguages[x].s2r || this.scriptshifterLanguages[x].r2s ){
          //     current[x] = this.scriptshifterLanguages[x]
          //     current[x].name = this.scriptshifterLanguages[x].label
          //     current[x].label = this.scriptshifterLanguages[x].label
          //   }else{
          //     if (current[x]){
          //       delete current[x]
          //     }
          //   }
          // }

          // window.localStorage.setItem('marva-scriptShifterOptions',JSON.stringify(current))
          this.scriptShifterOptions = JSON.parse(JSON.stringify(current))

          // console.log(this.scriptShifterOptions)

        },

        splitSor: function(sor){
          let split = []
          // /\s{1};\s{1}|,\s*(?=[^)^\]]*(?:\(|\[|$))|\&|and|und/g) --> split on <space>;<space> and commas not in ()
          // favor splitting on semicolon. Seems reliable to get the first name without bleed from other names. But after that, anything can happen
          // \s{1};\s{1}|;\s*(?=[^)^\]]*(?:\(|\[|$))|\&|and|und
          // ;\s+and|und|\&\s+|\s+e\s+|;\s+
          // ;|;\s?(?=(and))|(?<=;)\s?and
          // ;|;\s?(?=and)
          if (sor && sor.split(/(?:;?\s?(?:and|und|\&))\s?(?<=;.*)|\s?;\s?/g).length>1){
            split = sor.split(/(?:;?\s?(?:and|und|\&))\s?(?<=;.*)|\s?;\s?/g)
          } else if (sor && sor.split(/(?:,?\s?(?:and|und|\&))\s?(?<=,.*)|\s?,\s?/g).length>1){
            split = sor.split(/(?:,?\s?(?:and|und|\&))\s?(?<=,.*)|\s?,\s?/g)
          } else if (sor && sor.split(/\s+(?:and|und|\&){1}\s+/g).length>1){
            split = sor.split(/\s+(?:and|und|\&){1}\s+/g)
          }

          return split //.map((name) => name.trim())

          // SOR examples that make rules difficult
          // Cecilia Leibovitz ; photographs by David Lewis Taylor & Talia Marek
          // Ana Rodriguez Alvarez, Jeffrey J. Mora Sanchez (directores) ; prologo E. Raul Zaffaroni; prologo a la edicion costarricense Javier Llobet Rodriguez
          // Sally Friedman and Davy Schultz, Editors
          // Pedro Romaguera Esteva ; pròleg, Dr. Jordi Maíz Chacón, Professor de la UIB
          // Dina de Sousa e Santos (organizadora) ; prefácios, Professor Phillip Rothwell (Universidade de Oxford), Doutora Elisabete Vera Cruz (Universidade Agostinho Neto, UAN)
          // Archie Bogle and Don McKay ; compiled by by Gordon Andreassend, Andrew Blackman and Don McKay
          // editor-in-chief, Elaine Wyllie ; associate editors, Barry E. Gidal, Ahsan Moosa Naduvil Valappil, Howard P. Goodkin, Elaine Wirrell, Stephan Schuele
          // Alberto Pitta ; organização, Thais Darzé, Paulo Darzé ; curadoria e texto, Daniel Rangel
        },

        update670: function(){

          if (this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')){
            //remove the existing 670
            for (let idx in this.extraMarcStatements){
              if (this.extraMarcStatements[idx].fieldTag == "670"){
                this.removeRow(null, idx)
              }
            }

            let f670 = {
              fieldTag: '670',
              indicators: '##',
              value: `$a ${this.mainTitle}, ${this.mainTitleDate}:`
            }
            if (this.mainTitleNote!=''){
                f670.value = f670.value + ` $b ${this.mainTitleNote}`
            }
            if (this.instanceURI){
              f670.u = this.instanceURI
              f670.value = f670.value + ` $u ${this.instanceURI}`
            }

            this.extraMarcStatements.push(f670)
          }
        },

        setIndicators: function(row){
          let tag = row.fieldTag
          if (tag.length == 3 && this.tagMap[tag]){
            row.indicators = this.tagMap[tag]
          }
        },


        addDollar7: function(element){
          // 淑子金子金子

          let lang = null
          if (!this.bcp){
            lang = Object.keys(this.langs).reduce((a,b) => this.langs[a] > this.langs[b] ? a : b)
          } else {
            lang = this.bcp
          }
          let bcp = "\u200E$7(bcp47)" + lang

          let existingBcp = this.getPreferredBcp()
          if(element == 'fourXX'){
            this.fourXX = this.fourXX + bcp
            let fieldTag = this.fourXX.slice(0,3)
            let indicators = this.fourXX.slice(3,5)

            // if the bcpcode is in existingBcp, don't set the indicator

            if (!existingBcp.includes(bcp.replace('\u200E', '').trim())){
              // update indicator
              if (fieldTag == '430'){
                indicators = "1" + indicators.split("")[1]
              } else {
                indicators = indicators.split("")[0] + "1"
              }
            }

            let newString = fieldTag + indicators + this.fourXX.slice(5)
            this.fourXX = newString

          } else {
            element.value = element.value + bcp
            // update indicator
            if (!existingBcp.includes(bcp.replace('\u200E', '').trim())){
              if (element.fieldTag == '430'){
                element.indicators = "1" + element.indicators.split("")[1]
              } else {
                element.indicators = element.indicators.split("")[0] + "1"
              }
            }
          }

          this.checkFourXX()
        },

        setBcp: async function(event){
          if (this.fourXX == ''){
            alert("Add a non-Latin 4XX value to continue.")
            return
          }

          let val = false
          if (typeof event == 'object'){
            val = event.target.value
          }
          this.selectedBcp = val
          if (val != 'expand'){
            this.bcp = val.toLowerCase()
            return
          }

          let label = this.fourXX
          this.expandBcpSelection(label)

        },

        // TODO update tests
        expandBcpSelection: async function(label){
          let parts = label.match(/.+?(?=\$[a-z0-9]|$|\n)/g)
          let name = parts.filter(p => p.includes("$a"))[0]
          let bcpCodes = await utilsNetwork.fetchBCP47Codes(name)
          // add to langs
          for (let bcp of bcpCodes){
            this.langs[bcp.bcp47code] = bcp.score
          }
          this.selectedBcp = null
        },

        // return a list BCP codes tied to preferred variants
        getPreferredBcp: function(){
          let primary4XX = this.fourXX
          let additional4XX = this.extraMarcStatements.filter(ex => /4\d\d/.test(ex.fieldTag))

          let preferred = []
          let tag = primary4XX.slice(0,3)
          if (tag == '430'){
            if (primary4XX.charAt(3) == '1'){
              preferred.push(primary4XX)
            }
            additional4XX.map(ex => {
              let pref = ex.indicators.charAt(0)
              if (pref == '1'){
                preferred.push(ex.value)
              }
            })
          } else {
            if (primary4XX.charAt(4) == '1'){
              preferred.push(primary4XX)
            }
            additional4XX.map(ex => {
              let pref = ex.indicators.charAt(1)
              if (pref == '1'){
                preferred.push(ex.value)
              }
            })
          }

          let prefLangs = []
          let bcp = preferred.map(pref => {
            try{
              prefLangs.push(pref.match(/\$7(.*)$/g)[0])
            } catch {
              console.error("Error getting preferred BCP: ", pref.match(/\$7(.*)$/g))
            }
          })

          return prefLangs
        },

        // return true if the same BCP code appears with multiple preferred
        checkBcp: function(){
          let bcpList = this.getPreferredBcp()
          let seen = new Set();
          let duplicates = bcpList.filter(item => seen.has(item) ? true : !seen.add(item))

          if (duplicates.length > 0){
            return true
          }
          return false
        },
    },


    created(){
       // this.$nextTick(()=>{
        // createNacoStubXML
      // })

      // this.getLangs()

    },


    async mounted() {
      this.initalHeight = window.innerHeight * .9
      this.init()

    }

  }



</script>

<template>


    <VueFinalModal
      display-directive="show"
      :hide-overlay="false"
      :overlay-transition="'vfm-fade'"

      @beforeClose="storeBeforeClosing"

    >
        <VueDragResize
          :is-active="true"
          :w="850"
          :h="initalHeight"
          :x="initalLeft"
          :y="50"
          class="debug-modal"
          @resizing="dragResize"
          @dragging="dragResize"
          :sticks="['br']"
          :stickSize="22"
        >
          <div id="nar-fields-content" ref="narFieldsContent" @mousedown="onSelectElement($event)" @touchstart="onSelectElement($event)"
            :style="`background-color: ${preferenceStore.returnValue('--c-edit-modals-background-color')};`"
          >

            <div class="menu-buttons">
              <button class="close-button" @pointerup="close">X</button>
            </div>

            <template v-if="showPreview == false">

              <div style="display: flex; padding-top: 0.5em;">
                <div style="flex: 1;">
                  <h3 style="margin-bottom: 0.5em;">Create Name Authority Record</h3>
                </div>
                <div style="flex: 1; text-align: right;">
                  <button class="reset-button" @click="resetButton">Reset Form</button>
                </div>
              </div>

              <div style="display: flex; margin-bottom: 1em;">
                <div style="flex-grow: 1; position: relative;">
                  <button class="paste-from-search simptip-position-left" @click="set1xxFromSearchString(lastComplexLookupString); checkOneXX()" v-if="lastComplexLookupString && lastComplexLookupString.trim() != ''" :data-tooltip="'Paste value: ' + lastComplexLookupString"><span class="material-icons">content_paste</span></button>
                  <!-- <input type="text" ref="nar-1xx" v-model="oneXX" @input="checkOneXX" @keydown="keydown" @keyup="keyup" class="title" placeholder="1XX##$aDoe, Jane$d19XX-"> -->
                  <textarea
                    ref="nar-1xx"
                    v-model="oneXX"
                    placeholder="1XX##$aDoe, Jane$d19XX-"
                    :style="`color: ${preferenceStore.returnValue('--c-edit-main-literal-font-color')};`"
                    :class="['title', {'literal-bold': preferenceStore.returnValue('--b-edit-main-literal-bold-font')}]"
                    @input="checkOneXX"
                    @keydown="keydown" @keyup="keyup"
                    ></textarea>

                  <div v-if="populatedValue && populatedValue.marcKey && (!populatedValue.marcKey.includes(lastComplexLookupString.replace(/ *(\$[a-z]) */g, '$1')))">
                    (This value was found in the uncontrolled value of this component<span v-if="lastComplexLookupString"> Use your search value: <a href="#" @click.stop.prevent="set1xxFromSearchString(lastComplexLookupString); checkOneXX()">{{ lastComplexLookupString }}</a> instead?</span>)
                  </div>
                </div>
              </div>
              <div v-if="hyphenated4xx && !preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')" style="margin-bottom: 0.75em;">
                <input type="checkbox" id="buildHyphenated4xx" name="buildHyphenated4xx" v-model="buildHyphenated4xx" style="margin-right: 1em;"/>
                <label for="buildHyphenated4xx" style="vertical-align: super;">Add Hyphenated 4XX: <span style="background-color: whitesmoke; font-family: 'Courier New', Courier, monospace;">{{ hyphenated4xx.preview }}</span></label>

              </div>
              <div style="display: flex; margin-bottom: 1em;">
                <div style="flex-grow: 1;">
                  <button class="paste-from-search simptip-position-left" @click="fourXX = '4XX##$a'+lastComplexLookupString; checkFourXX() " :data-tooltip="'Paste value: ' +lastComplexLookupString" v-if="lastComplexLookupString && lastComplexLookupString.trim() != ''"><span class="material-icons">content_paste</span></button>
                  <button class="dollar-7-auto simptip-position-left" @click="addDollar7('fourXX')" data-tooltip="Add a BCP code" v-if="Object.keys(langs).length > 0">$7</button>
                  <!-- <input type="text" ref="nar-4xx" v-model="fourXX" @input="checkFourXX" class="title" @keydown="keydown" @keyup="keyup" placeholder="4XX##$a....$d...."> -->
                  <textarea
                    id="4XX-input-main"
                    ref="nar-4xx"
                    v-model="fourXX"
                    placeholder="4XX##$a....$d...."
                    :style="`color: ${preferenceStore.returnValue('--c-edit-main-literal-font-color')};`"
                    :class="['title', {'literal-bold': preferenceStore.returnValue('--b-edit-main-literal-bold-font')}]"
                    @input="checkFourXX()"
                    @keydown="keydown" @keyup="keyup"
                    ></textarea>
                </div>
              </div>

              <div style="display: flex; margin-bottom: 1em; gap:1em">
                <div style="flex: 1;">
                  <select @change="presetChange" class="preset-select">
                    <option class="preset-option" value="home">Presets</option>
                    <option class="preset-option" value="1000#">"1000 "</option>
                    <option class="preset-option" value="1001#">"1001 "</option>
                    <option class="preset-option" value="1000#and 4000#">"1000 " &amp; "4000 "</option>
                    <option class="preset-option" value="1001#and 4001#">"1001 " &amp; "4001 "</option>
                    <option class="preset-option" value="1101#">"1101 "</option>
                    <option class="preset-option" value="1101#and 4101#">"1101 " &amp; "4101 "</option>
                    <option class="preset-option" value="1102#">"1102 "</option>
                    <option class="preset-option" value="1102#and 4102#">"1102 " &amp; "4102 "</option>
                    <option class="preset-option" value="1112#">"1112 "</option>
                    <option class="preset-option" value="1112#and 4112#">"1112 " &amp; "4112 "</option>
                    <option class="preset-option" value="130##">"130##"</option>
                    <option class="preset-option" value="430#and 430##">"130##" &amp; "430##"</option>
                    <option class="preset-option" value="151##">"151##"</option>
                    <option class="preset-option" value="151##and 451##">"151## &amp; 451##"</option>
                  </select>
                </div>

                <div style="flex: 1;">
                  <select @change="transliterateChange">
                    <option value="home">Transliterate</option>
                    <option value="home2" v-if="transliterateOptions().length == 0">You have no Scriptshifter languages set. Use Preferences->Scriptshifter</option>
                    <template v-for="ss in transliterateOptions()">
                      <option :value="ss.key+'-'+ss.dir">{{ ss.label }}</option>
                    </template>
                  </select>
                </div>
              </div>

              <div>
                Set BCP
                <select @change="setBcp" v-model="selectedBcp">
                  <template v-for="(value, key) in langs">
                    <option :value="key">{{ key }}</option>
                  </template>
                  <option value="expand" @click="setBcp">Expand</option>
                </select>
              </div>





              <div id="error-info">

                <div>
                  <div class="error-info-title">Heading Uniqueness Check:</div>
                  <div class="error-info-display">

                    <template v-if="searching">


                      <div>
                        <span class="material-icons search-in-progress-icon">search</span>
                        <span class="search-in-progress-text">Searching...</span>
                      </div>

                    </template>
                    <template v-else>

                      <div v-if="oneXX.trim().length == 0">
                        <span class="error-info-display-field">Enter 1XX value to search</span>
                      </div>

                      <template v-if="oneXXExactMatches.length>0">
                        <div>
                          <span class="material-icons not-unique-icon">cancel</span>
                          <span class="not-unique-text">1XX Heading FOUND in LCNAF file:</span>
                          <div v-for="r in oneXXExactMatches" style="margin-bottom: 0.25em; padding-left: 2em;">
                            <a :href="r.uri" target="_blank">{{ r.authLabel }}</a> <span v-if="r.contributions">({{ r.contributions  }} Contributions)</span>
                          </div>


                        </div>
                      </template>


                      <template v-if="oneXXExactMatches.length==0 && oneXXParts && oneXXParts.a && searching==false">
                        <div>
                          <span class="material-icons unique-icon">check</span>
                          <span class="not-unique-text">1XX: Heading NOT found in LCNAF file:</span>
                        </div>
                      </template>

                      <template v-if="oneXXResults.length>0">

                        <div>
                          1XX: Partial Matches:
                        </div>

                        <template v-if="oneXXResults.length>0 && oneXXResults.length<=5">
                          <div v-for="r in oneXXResults" style="margin-bottom: 0.25em; padding-left: 2em;">
                            <a v-if="oneXXExactMatches.map(r => r.uri).indexOf(r.uri) === -1" :href="r.uri" target="_blank">{{ r.name }}</a> <span v-if="r.contributions">({{ r.contributions  }} Contributions)</span>
                            <div class="variantMatchIndent" v-if="r.variantMatch && r.variantMatch.length>0">
                              <div v-for="l in r.variantMatch">{{ l }} (variant label)</div>
                            </div>
                          </div>
                        </template>


                        <template v-else-if="oneXXResults.length>0 && oneXXResults.length>5">
                        <details style="margin-bottom: 1em; padding-left: 2em;">
                          <summary>There are {{ oneXXResults.length }} hits on that name.</summary>
                          <div v-for="r in oneXXResults">
                            <a :href="r.uri" target="_blank">{{ r.name }}</a> <span v-if="r.contributions">({{ r.contributions  }} Contributions)</span>
                          </div>
                        </details>
                        </template>

                      </template>


                      <template v-if="fourXXResults.length>0">
                        <div>
                          <span class="material-icons not-unique-icon">cancel</span>
                          <span class="not-unique-text">4XX Heading FOUND in LCNAF file:</span>
                        </div>
                      </template>


                      <template v-if="fourXXResults.length==0 && fourXXParts && fourXXParts.a && searching==false">
                        <div>
                          <span class="material-icons unique-icon">check</span>
                          <span class="not-unique-text">4XX: Heading NOT found in LCNAF file:</span>
                        </div>
                      </template>

                      <template v-if="fourXXResults.length>0 && fourXXResults.length<=5">
                        <div v-for="r in fourXXResults" style="margin-bottom: 0.25em; padding-left: 2em;">
                          <a :href="r.uri" target="_blank">{{ r.name }}</a> <span v-if="r.contributions">({{ r.contributions  }} Contributions)</span>
                        </div>
                      </template>
                      <template v-else-if="fourXXResults.length>0 && fourXXResults.length>5">
                      <details style="margin-bottom: 1em; padding-left: 2em;">
                        <summary>There are {{ fourXXResults.length }} hits on that name.</summary>
                        <div v-for="r in fourXXResults">
                          <a :href="r.uri" target="_blank">{{ r.name }}</a> <span v-if="r.contributions">({{ r.contributions  }} Contributions)</span>
                        </div>
                      </details>
                      </template>

                      <template v-if="fiveXXResults.length == 1">
                        <div>
                          <span class="material-icons unique-icon">check</span>
                          <span class="not-unique-text">5XX Heading FOUND in LCNAF file:</span>
                        </div>
                      </template>
                      <template v-else-if="fiveXXResults.length > 1">
                        <div>
                          <span class="material-icons warning">warning</span>
                          <span class="not-unique-text">5XX Heading FOUND <span style="font-weight: bold;">MULTIPLE</span> in LCNAF file:</span>
                        </div>
                      </template>


                      <template v-if="fiveXXResults.length==0 && fiveXXParts && fiveXXParts.a && searching==false">
                        <div>
                          <span class="material-icons not-unique-icon">cancel</span>
                          <span class="not-unique-text">5XX: Heading NOT found in LCNAF file:</span>
                        </div>
                      </template>

                      <template v-if="fiveXXResults.length>0 && fiveXXResults.length<=5">
                        <div v-for="r in fiveXXResults" style="margin-bottom: 0.25em; padding-left: 2em;">
                          <a :href="r.uri" target="_blank">{{ r.name }}</a> <span v-if="r.contributions">({{ r.contributions  }} Contributions)</span> <button class="replace-button" @click="replace5XX(r)"><span class="material-icons replace-5xx">south</span></button>
                        </div>
                      </template>
                      <template v-else-if="fiveXXResults.length>0 && fiveXXResults.length>5">
                      <details style="margin-bottom: 1em; padding-left: 2em;">
                        <summary>There are {{ fiveXXResults.length }} hits on that name.</summary>
                        <div v-for="r in fiveXXResults">
                          <a :href="r.uri" target="_blank">{{ r.name }}</a> <span v-if="r.contributions">({{ r.contributions  }} Contributions)</span> <button class="replace-button" @click="replace5XX(r)"><span class="material-icons replace-5xx">south</span></button>
                        </div>
                      </details>
                      </template>







                    </template>

                    <template v-if="oneXXErrors.length>0">
                      <div v-for="e in oneXXErrors">
                        <div><span class="material-icons warning">warning</span><span class="warning-text">{{ e }}</span></div>
                      </div>
                    </template>
                    <template v-if="fourXXErrors.length>0">
                      <div v-for="e in fourXXErrors">
                        <div><span class="material-icons warning">warning</span><span class="warning-text">{{ e }}</span></div>
                      </div>
                    </template>


                  </div>
                </div>


                <!-- <div v-if="!this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')"> -->
                <!-- Always show these checks, 670 stuff can slip through -->
                <div>
                  <div class="error-info-title">Other Checks:</div>

                  <template v-if="!checkBcp()">
                        <div>
                          <span class="material-icons unique-icon">check</span>
                          <span class="not-unique-text">No duplicate preferred BCP</span>
                        </div>
                  </template>
                  <template v-else>
                    <div>
                          <span class="material-icons not-unique-icon">cancel</span>
                          <span class="not-unique-text">Duplicate Preferred BCP</span><span data-tooltip="Multiple of the same BCP code are marked preferred." class="simptip-position-left"><span class="material-icons help-icon">help</span></span>
                        </div>
                  </template>

                  <template v-if="goodTags()">
                        <div>
                          <span class="material-icons unique-icon">check</span>
                          <span class="not-unique-text">All Tags Present</span>
                        </div>
                  </template>
                  <template v-else>
                    <div>
                          <span class="material-icons not-unique-icon">cancel</span>
                          <span class="not-unique-text">Tag Missing</span><span data-tooltip="Add missing Tag in the red field" class="simptip-position-left"><span class="material-icons help-icon">help</span></span>
                        </div>
                  </template>

                  <template v-if="goodIndicators()">
                        <div>
                          <span class="material-icons unique-icon">check</span>
                          <span class="not-unique-text">All Indicators Present</span>
                        </div>
                  </template>
                  <template v-else>
                    <div>
                          <span class="material-icons not-unique-icon">cancel</span>
                          <span class="not-unique-text">Indicators Missing or Invalid</span><span data-tooltip="Add missing indicator in the red field" class="simptip-position-left"><span class="material-icons help-icon">help</span></span>
                        </div>
                  </template>

                  <template v-if="this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode') && !good670()">
                    <div>
                      <span class="material-icons not-unique-icon">cancel</span>
                      <span class="not-unique-text">Placeholder in 670 $b</span>
                    </div>
                  </template>

                  <template v-if="mainTitle">
                        <div>
                          <span class="material-icons unique-icon">check</span>
                          <span class="not-unique-text">670 $a: Found</span>
                        </div>
                  </template>
                  <template v-else>
                    <div>
                          <span class="material-icons not-unique-icon">cancel</span>
                          <span class="not-unique-text">670 $a: NOT Found</span><span data-tooltip="Add main title to Work" class="simptip-position-left"><span class="material-icons help-icon">help</span></span>
                        </div>
                  </template>


                  <template v-if="mainTitleDate">
                        <div>
                          <span class="material-icons unique-icon">check</span>
                          <span class="not-unique-text">670 $a Date: <input v-model="mainTitleDate" :disabled="this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')" /></span>
                        </div>
                  </template>
                  <template v-else>
                    <div>
                      <span class="material-icons not-unique-icon">cancel</span>
                      <span class="not-unique-text">670 $a Date: NOT Found</span><span data-tooltip="Add date to Instance Provision Activity" class="simptip-position-left"><span class="material-icons help-icon">help</span></span>
                    </div>
                  </template>


                  <template v-if="mainTitleLccn">
                        <div>
                          <span class="material-icons unique-icon">check</span>
                          <span class="not-unique-text">670 $w: Found</span>
                        </div>
                  </template>
                  <template v-else>
                    <div>
                          <span class="material-icons not-unique-icon">cancel</span>
                          <span class="not-unique-text">670 $w: NOT Found</span> <span data-tooltip="Add LCCN to Instance" class="simptip-position-left"><span class="material-icons help-icon">help</span></span>
                        </div>
                  </template>

                  <div style="white-space: nowrap; display: inline-block; width: 80%">
                    <span class="material-icons edit-icon">edit</span>
                    <label>670 $b: </label>

                    <input :class="['literal-input', {'literal-bold': preferenceStore.returnValue('--b-edit-main-literal-bold-font')}]" placeholder="(optional)" v-model="mainTitleNote" @keydown="keydown" @keyup="keyup" :style="`width:100%; margin-bottom:0.25em; font-size: ${preferenceStore.returnValue('--n-edit-main-literal-font-size')}; color: ${preferenceStore.returnValue('--c-edit-main-literal-font-color')};`" :disabled="this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')" />

                    <template v-if="statementOfResponsibilityOptions && statementOfResponsibilityOptions.length>0">
                      <div style="padding: 0.2em; display: flex; flex-wrap: wrap">
                        Multi SOR found:
                        <template v-for="(sor, index) in statementOfResponsibilityOptions">
                          <button style="font-size: 0.75em;" @click="mainTitleNote = profileStore.checkCip() ? 'CIP title page (' + sor.trim() + ')' : 'title page (' + sor.trim() + ')'; update670()">{{ sor }}</button>
                        </template>
                      </div>

                    </template>
                  </div>

                  <template v-if="mainTitle && mainTitleDate && mainTitleLccn">
                    <div class="selectable" style="font-family: monospace; background-color: whitesmoke; padding: 0.2em;">670 $a{{ mainTitle }},{{ mainTitleDate }}: {{ (mainTitleNote!='') ? `$b${mainTitleNote}` : '' }}</div>
                  </template>
                  <template v-else>
                    <div class="selectable" style="font-family: monospace; background-color: whitesmoke; padding: 0.2em;">Missing 670 Data! Can't build 670.</div>
                  </template>

                  <template v-if="zero46 && Object.keys(zero46).length>0">
                    <div v-if="getOneXXtag() == '100'" class="selectable" style="font-family: monospace; background-color: whitesmoke; padding: 0.2em;">046  {{ (zero46.f) ? ("$f" + zero46.f) : "" }}{{ (zero46.g) ? ("$g" + zero46.g) : "" }}$2edtf</div>
                    <div v-else-if="getOneXXtag() == '110'" class="selectable" style="font-family: monospace; background-color: whitesmoke; padding: 0.2em;">046  {{ (zero46.q) ? ("$q" + zero46.q) : "" }}{{ (zero46.r) ? ("$r" + zero46.r) : "" }}$2edtf</div>
                    <div v-else-if="getOneXXtag() == '111'" class="selectable" style="font-family: monospace; background-color: whitesmoke; padding: 0.2em;">046  {{ (zero46.s) ? ("$s" + zero46.s) : "" }}{{ (zero46.t) ? ("$t" + zero46.t) : "" }}$2edtf</div>
                  </template>

                  <div class="selectable" style="font-family: monospace; padding: 0.2em;" v-if="!this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')">

                    <!-- <input type="checkbox" v-model="add667" id="add-667"/>
                    <label for="add-667" style="vertical-align: super; padding-left: 1em;">Add 667 Note</label> -->

                  </div>




                </div>

              </div>
              <button @click="toggleAdvancedNARMode">
                <span v-if="!this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')">Use advanced NAR mode</span>
                <span v-if="this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')">Use regular mode</span>
              </button>
              <div v-if="this.preferenceStore.returnValue('--b-edit-complex-nar-advanced-mode')">
                <hr/>
                <!-- <details>
                  <summary>Help</summary>
                  Advanced mode allows you to add arbitrary MARC fields to the NAR. If you
                </details> -->
                <div>
                  <div v-for="(row, index) in this.extraMarcStatements" :key="index" class="advanced-row">
                    <input
                      type="text"
                      v-model="row.fieldTag"
                      maxlength="3"
                      placeholder="TAG"
                      @input="setIndicators(row)"
                      :class="['extra-marc-tag', {'literal-bold': preferenceStore.returnValue('--b-edit-main-literal-bold-font'), 'missing-indicators': row.fieldTag.length != 3}]"
                      :style="`margin-right: 1em; width: 50px; font-size: ${preferenceStore.returnValue('--n-edit-main-literal-font-size')}; color: ${preferenceStore.returnValue('--c-edit-main-literal-font-color')};`"
                    />
                    <input
                      type="text"
                      v-model="row.indicators"
                      maxlength="2"
                      placeholder="IND"
                      :style="`margin-right: 1em; width: 40px; font-family: 'Courier New', Courier, monospace; font-size: ${preferenceStore.returnValue('--n-edit-main-literal-font-size')}; color: ${preferenceStore.returnValue('--c-edit-main-literal-font-color')};`"
                      :class="['extra-marc-ind', {'literal-bold': preferenceStore.returnValue('--b-edit-main-literal-bold-font'), 'missing-indicators': row.indicators.length != 2 || !/[0-9# ]{2}/.test(row.indicators)}]"
                    />

                    <textarea
                      :id="`extra-input-${index}`"
                      v-model="row.value"
                      placeholder="$a xyz $b abc..."
                      :style="`margin-right: 1em; flex-grow: 1; font-size: ${preferenceStore.returnValue('--n-edit-main-literal-font-size')}; color: ${preferenceStore.returnValue('--c-edit-main-literal-font-color')};`"
                      :class="['extra-marc-field', {'literal-bold': preferenceStore.returnValue('--b-edit-main-literal-bold-font')}]"
                      @keydown="keydown" @keyup="keyup"
                      @input="/[45]\d\d/.test(row.fieldTag) ? checkFourXX(row, index) : null"
                    ></textarea>

                    <div style="height: 100%;">
                      <button v-if="/4\d\d/.test(row.fieldTag)" @click="addDollar7(row)" style="display:block;">$7</button>
                      <button v-if="/4\d\d/.test(row.fieldTag)" @click="expandBcpSelection(row.value)" style="display:block;">Expand</button>
                    </div>

                    <button v-if="extraMarcStatements.length-1 != index" @click="removeRow($event,index)"  style="margin-left: 0.1em;" data-tooltip="Remove Row" class="simptip-position-left" > - </button>
                    <button v-if="extraMarcStatements.length-1 == index && index != 0" @click="removeRow($event,index)" style="margin-left: 1em;">-</button>
                    <button v-if="extraMarcStatements.length-1 == index" @click="addRow" style="margin-left: 1em;">Add Row</button>
                  </div>
                </div>


              </div>



            </template>


            <template v-if="showPreview==true">

              <textarea class="preview" disabled>
                {{ MARCText }}
              </textarea>

              <div v-if="validating == true">

                <span class="validating-text">Validating NAR</span><span class="dot"></span><span class="dot"></span><span class="dot"></span>
              </div>
              <div v-if="validating == false && validationResult">
                <span class="validating-text"  style="padding-right: 0.5em;">Validation Result:</span>
                <span v-if="validationResult && validationResult.validation && validationResult.validation[0] && validationResult.validation[0].level && validationResult.validation[0].level == 'SUCCESS' ">
                  <span class="validating-text"> <span  class="material-icons-outlined check_box nar-valid">check_box</span>NAR passed check</span>
                </span>
                <template v-if="validationResult && validationResult.validation && validationResult.validation[0] && validationResult.validation[0].level  && validationResult.validation[0].level != 'SUCCESS'">
                  <span class="validating-text"> <span  class="material-icons-outlined error nar-invalid">warning</span>NAR Check ran into issues</span>
                  <ul>
                  <template v-for="message in validationResult.validation">
                    <li :class="'level-' + message.level"><code>{{ message.message }}</code></li>
                  </template>
                  </ul>
                </template>
                <span v-if="validationResult && validationResult.status && validationResult.status.status && validationResult.status.status == 'error'">
                  <span class="validating-text"> <span  class="material-icons-outlined sentiment_very_dissatisfied nar-invalid">sentiment_very_dissatisfied</span> SERVER ERROR</span>
                  <div><code><pre>Could not check, server issue: {{ validationResult }}</pre></code></div>
                </span>



              </div>
            </template>



            <hr>

            <div v-if="populatedValue && populatedValue.marcKey && !populatedValue.URI" style="text-align: center;">
                    Adding this NAR will replace the uncontrolled value in this component.
            </div>
            <div v-if="populatedValue && populatedValue.marcKey && populatedValue.URI" style="text-align: center;">
                    WARNING: Adding this NAR will overwrite the controlled value already in this component.
            </div>


            <div style="display: flex; padding: 1.5em;" v-if="postStatus=='unposted' && showPreview == false">
              <div style="flex:1; text-align: center;"><button style="line-height: 1.75em;font-weight: bold;font-size: 1.05em;" @click="buildNacoStub" :disabled="disableAddButton">Preview NAR</button></div>
              <div style="flex:1; text-align: center"><button @click="close" style="line-height: 1.75em;font-weight: bold;font-size: 1.05em;">Cancel</button></div>
            </div>

            <div style="display: flex; padding: 1.5em;" v-if="postStatus=='unposted' && showPreview == true">
              <div style="flex:1; text-align: center;"><button class="post-nar-button" style="line-height: 1.75em;font-weight: bold;font-size: 1.05em;" @click="postNacoStub" :disabled="disableAddButton">Post NAR</button></div>
              <div style="flex:1; text-align: center"><button @click="showPreview=false" style="line-height: 1.75em;font-weight: bold;font-size: 1.05em;">Go Back</button></div>
            </div>


            <div style="display: flex; padding: 1.5em; font-size: 1.5em;" v-if="postStatus=='posting'">
              <div >Posting... Please wait...</div>
            </div>

            <textarea spellcheck="false" style="width: 100%; min-height: 200px;" v-if="tmpErrorMessage">{{ tmpErrorMessage }}</textarea>


            <div style="display: flex; padding: 0 1.5em 1.5em 1.5em;" v-if="postStatus=='posted'">
              <div >The NAR was created! If you would like to see it please click the link, it will open in new tab:</div>
              <div><a :href="newNarUri" target="_blank">{{ newNarUri }}</a></div>
            </div>
            <div v-if="postStatus=='posted'" style="text-align: center;">
              <button @click="close" style="line-height: 1.75em;font-weight: bold;font-size: 1.05em;">Close</button>

            </div>


          </div>


        </VueDragResize>
    </VueFinalModal>




</template>
<style>


  .content-container{
    background-color: white;
  }

</style>

<style scoped>

.variantMatchIndent{
  padding-left: 1em;
  font-size: 0.9em;
  color: gray;
}
.nar-valid{
  color: green;
  font-weight: bold;
  vertical-align: bottom;

}
.nar-invalid{
  color: rgb(255, 145, 0);

  vertical-align: bottom;

}
.validating-text{
  font-size: 1.25em;
  font-weight: bold;
}

.advanced-row{
  display: flex; align-items: center; margin-bottom: 0.5em;

}
.advanced-row input{
  font-family: monospace;
  font-size: 1.1em;
}
.post-nar-button{
  -webkit-box-shadow:0px 0px 53px 4px rgba(46,255,53,0.9);
  -moz-box-shadow: 0px 0px 53px 4px rgba(46,255,53,0.9);
  box-shadow: 0px 0px 53px 4px rgba(46,255,53,0.9);

}
.preview{
  background-color: whitesmoke;
  min-height: 350px;
  width: 100% !important;
  font-family: 'Courier New', Courier, monospace;
  font-size: 1.1em;
}

.preset-select, .preset-option{
 font-family: monospace;
}

.paste-from-search{
  position: absolute;
  right: 2px;
  top:2px;
  z-index: 1000;
  padding: 0;

}

.paste-from-search .material-icons{
  font-size: 19px;
}

.dollar-7-auto{
  position: absolute;
  right: 2px;
  top: 30px;
  z-index: 1000;
  padding: 0;
}

  #error-info{
    clear: both;
    display: flex;
    padding-top: 1em;
  }
  #error-info div{
    flex: 1;
  }
  .error-info-title{
    font-weight: bold;
  }
  .error-info-display{
    padding-left: 0.5em;
    padding-top: 0.25em;
  }
  .error-info-display-field{
    font-family: monospace;
    background-color: whitesmoke;

  }

  hr{
    margin-top: 2em;
    margin-bottom: 2em;
  }
select{
  font-size: 1.35em;
}

  .warning{
    padding-right: 5px;
    color:orangered;
    font-size: 20px;
  }
  .warning-text{
    vertical-align: bottom;
  }

  .creator-label{
    background-color: whitesmoke;
    font-family: monospace;
    padding: 0.2em;
    margin-right: 0.2em;
  }

  .title{
    font-size: 1.35em;
    font-family: monospace;
    width:100%;
  }
  .title-button{
    margin-left: 1em;
  }
  .title-button-copy{
    vertical-align: super;
  }

  .checkbox-option{
    width: 20px;
    height: 20px;
  }

  input[type=checkbox]{
    width: 25px;
    height: 25px;
  }
  input{
    font-family: monospace;
  }

  .help-icon{
    font-size: 20px;
  }


  .option{
    display: flex;
  }
  .option-title{
    flex:2;
  }
  .option-title-header{
    font-weight: bold;
  }
  .option-title-desc{
    font-size: 0.8em;
    color:gray;
  }
  #nar-fields-content{
    padding: 1em;

    overflow-y: scroll;

  }
  .menu-buttons{
    margin-bottom: 2em;
    position: relative;
  }
  .close-button{
    position: absolute;
    right: 5px;
    top: 5px;
    background-color: white;
    border-radius: 5px;
    border: solid 1px black;
    cursor: pointer;
  }

  .disable-voyager-container{
    margin-top: 1em;
    margin-bottom: 1em;
    display: flex;
    align-items: center;
  }


  .disable-voyager-container div{
    flex: 1;
  }
  .disable-voyager-container-check{
    flex: 0 !important;
    padding-right: 1em;
  }

  .search-in-progress-icon{
    animation: grow 1s infinite;
  }
  .search-in-progress-text{
    vertical-align: super;
  }

  .not-unique-icon{
    color: red;
    font-size: 20px;
    padding-right: 5px;
  }
  .not-unique-text{
    vertical-align: super;
  }

  .unique-icon{
    color: green;
    font-size: 20px;
    padding-right: 5px;
  }

  .edit-icon {
    color: black;
    font-size: 20px;
    padding-right: 5px;
  }

  .literal-bold {
    font-weight: bold;
  }

  .missing-indicators {
    border-color: red;
    background-color: red;
  }

  @keyframes grow {
    0% { transform: scale(1); }
    50% { transform: scale(2); color: blue }
    100% { transform: scale(1); }
  }

  .replace-button{
    padding: 0;
  }
  .replace-5xx {
    font-size: 1em;
  }

  .level-WARN,
  .level-ERROR,
  .level-INFO {
    border-radius: 12px;
    padding-left: 5px;
    border: 1px solid transparent;
    margin-bottom: 3px;
  }

  .level-WARN {
    background-color: #fff3cd;
    color: #856404;
    border-color: #ffeeba;
  }
  .level-ERROR {
    background-color: #f8d7da;
    color: #721c24;
    border-color: #f5c6cb;
  }
  .level-INFO {
    background-color: #d1ecf1;
    color: #0c5460;
    border-color: #bee5eb;
  }

</style>